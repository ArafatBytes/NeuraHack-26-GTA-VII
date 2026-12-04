"""Pattern ensemble: leaderboard of every candidate, soft voting, stacking, calibration, conformal sets,
member disagreement, and the final pattern_v2 runtime model (app/ensemble.PatternEnsemble).

Protocol (common.py): members are fit on train. Everything this script learns (vote weights, the stacker,
the temperature, the conformal threshold) is learned on val, inside 5 DMA-grouped folds so the val number
used for selection is out-of-fold. Configurations are chosen by common.selection_score on val (OOF) +
shifted_A. test and shifted_B are scored once, for the report.

Besides the 12 saved candidates, three members are trained here on the context view (features.py +
features_extra.py), because the two context models are the only ones that see it: XGBoost on ctx + the
noise-scaled deviations, spline logistic regression and ExtraTrees. Their hyperparameters are the ones the
boosting / diverse tasks already selected (on val + shifted_A); nothing is tuned here.

    cd "/d/Project Based Learning/NeuraHack-26-GTA-VII"
    MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/repo" -v "$(pwd -W)/backend/train/corpus:/corpus:ro" \
      neurahack-26-gta-vii-api python /repo/backend/train/t_ensemble.py [config]

[config] (e.g. vote_eq:top3) ships that leaderboard config instead of the selection rule's pick; the json records both.
"""

from __future__ import annotations

import os

for var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(var, "6")  # shared machine; BLAS / OpenMP would otherwise take all 20 cores

import json  # noqa: E402
import sys  # noqa: E402
import time  # noqa: E402
import warnings  # noqa: E402
from pathlib import Path  # noqa: E402

import joblib  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from scipy.optimize import minimize, minimize_scalar  # noqa: E402
from sklearn.linear_model import LogisticRegression  # noqa: E402
from sklearn.metrics import roc_auc_score  # noqa: E402
from sklearn.model_selection import GroupKFold  # noqa: E402

sys.path.insert(0, "/repo/backend/train")
from common import CANDIDATES, CLASSES, CORPUS, FEATURE_COLUMNS, SEED, metrics, selection_score  # noqa: E402
from t_context import RAW, load_splits  # noqa: E402  (base + extra features per split, rows = common.load's)

from app.ensemble import EPS, LOSS_INDEX, VIEWS, PatternEnsemble, add_noise_scaled, softmax  # noqa: E402

warnings.filterwarnings("ignore", message=".*eval_set.* is deprecated")
SPLITS = ["val", "test", "shifted_A", "shifted_B"]
MODELS = Path("/repo/backend/app/models")
N_JOBS = 6
FOLDS = 5
TOP_K = range(2, 7)
DUP_CORR = 0.9  # two members whose val residuals correlate above this are near-duplicates
TIE = 0.005  # selection scores this close are a tie: fewer false alarms, then the simpler model, wins
COVERAGE = 0.9
MAX_MB = 15


# ---------------------------------------------------------------- members

def view_of(name: str) -> str:
    return "ctx" if name.startswith("ctx_") else "base_z" if name.endswith("_z") else "base"


def single_thread(model):
    """Served inside the API on small batches: one thread per model (same predictions)."""
    for est in (model, *getattr(model, "named_steps", {}).values()):
        if "n_jobs" in est.get_params(deep=False):
            est.set_params(n_jobs=1)
    return model


def size_mb(model) -> float:
    path = Path("/tmp/_size.joblib")
    joblib.dump(model, path, compress=3)
    return round(path.stat().st_size / 2**20, 2)


def load_candidates() -> dict:
    out = {}
    for path in sorted(CANDIDATES.glob("*.json")):
        name = path.stem
        model = joblib.load(CANDIDATES / f"{name}.joblib")
        if hasattr(model, "named_steps") and "derive" in model.named_steps:
            model = model.named_steps["model"]  # its add_noise_scaled step is app.ensemble's ("base_z" view)
        z = np.load(CANDIDATES / f"{name}.probs.npz")
        info = json.loads(path.read_text())
        out[name] = {"view": view_of(name), "model": single_thread(model), "probs": {s: z[s] for s in SPLITS}, "source": "candidate",
                     "family": info["family"], "fit_seconds": info["fit_seconds"], "inference_ms_per_1000_rows": info["inference_ms_per_1000_rows"]}
    return out


def logreg_pipeline(columns: list[str]):
    """div_logreg's selected recipe (10 quantile knots, C=0.1) on any column list."""
    from sklearn.compose import ColumnTransformer
    from sklearn.impute import SimpleImputer
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import SplineTransformer, StandardScaler

    binary = {"loss_is_negative", "is_stale", "is_estimated", "metered_up_days_7d"}
    continuous = [i for i, c in enumerate(columns) if c not in binary]
    splines = ColumnTransformer([("spline", SplineTransformer(n_knots=10, degree=3, knots="quantile", extrapolation="constant"), continuous)],
                                remainder="passthrough")
    return make_pipeline(SimpleImputer(strategy="median", add_indicator=True), splines, StandardScaler(),
                         LogisticRegression(C=0.1, max_iter=2000, random_state=SEED))


def train_context_members(V: dict, y: dict) -> dict:
    """Three more members on the context view, hyperparameters inherited from the other tasks' winners."""
    import xgboost as xgb
    from sklearn.ensemble import ExtraTreesClassifier

    cache = os.environ.get("ENSEMBLE_CACHE")  # dev only: skip refitting while iterating on the combiner
    if cache and Path(cache).exists():
        return joblib.load(cache)
    specs = {
        # boost_xgb_z's selected config, now on ctx + z; early-stopped on val log loss like the original
        "ens_ctx_xgb_z": ("ctx_z", "gradient boosting / xgb on ctx + z",
                          lambda: xgb.XGBClassifier(max_depth=6, learning_rate=0.1, subsample=0.7, colsample_bytree=0.5, min_child_weight=1,
                                                    n_estimators=3000, tree_method="hist", eval_metric="mlogloss", early_stopping_rounds=30,
                                                    n_jobs=N_JOBS, random_state=SEED)),
        "ens_ctx_logreg": ("ctx", "spline logistic regression on ctx", lambda: logreg_pipeline(VIEWS["ctx"])),
        # div_et's recipe with 100 trees and leaves of 10 (div_et: 300 and 5, 37 MB), to fit the 15 MB budget
        "ens_ctx_et": ("ctx", "ExtraTrees on ctx",
                       lambda: ExtraTreesClassifier(n_estimators=100, min_samples_leaf=10, max_features="sqrt", n_jobs=N_JOBS, random_state=SEED)),
    }
    out = {}
    for name, (view, family, make) in specs.items():
        cols = VIEWS[view]
        model = make()
        t0 = time.perf_counter()
        if name == "ens_ctx_xgb_z":
            model.fit(V["train"][cols], y["train"], eval_set=[(V["val"][cols], y["val"])], verbose=False)
        else:
            model.fit(V["train"][cols], y["train"])
        fit_s = time.perf_counter() - t0
        single_thread(model)
        t0 = time.perf_counter()
        probs = {s: model.predict_proba(V[s][cols]) for s in SPLITS}
        ms = 1000 * (time.perf_counter() - t0) / sum(len(y[s]) for s in SPLITS) * 1000
        extra = {"n_iter": int(model.best_iteration) + 1} if name == "ens_ctx_xgb_z" else {}
        out[name] = {"view": view, "model": model, "probs": probs, "source": "trained in t_ensemble.py", "family": family,
                     "fit_seconds": round(fit_s, 1), "inference_ms_per_1000_rows": round(ms, 2), **extra}
        print(f"  trained {name} in {fit_s:.0f}s {extra}", flush=True)
    if cache:
        joblib.dump(out, cache, compress=3)
    return out


def check_member_probs(members: dict, V: dict) -> None:
    """Every member, run through the runtime views, reproduces its saved val probabilities."""
    for name, m in members.items():
        ens = PatternEnsemble([(name, m["view"], m["model"])])
        p = ens.member_proba(V["val"])[name]
        assert np.abs(p - m["probs"]["val"]).max() < 1e-5, name
    print(f"  {len(members)} members reproduce their saved val probabilities through app.ensemble", flush=True)


# ---------------------------------------------------------------- scoring helpers

def report(probs: dict, y: dict) -> dict:
    m = {s: metrics(y[s], probs[s]) for s in probs}
    return {"metrics": m, "selection_score": selection_score({"metrics": m})}


def ece(y: np.ndarray, p: np.ndarray, bins: int = 15) -> float:
    """Top-label expected calibration error, equal-width bins."""
    conf, hit = p.max(1), (p.argmax(1) == y)
    idx = np.minimum((conf * bins).astype(int), bins - 1)
    return round(float(sum(abs(hit[idx == b].mean() - conf[idx == b].mean()) * (idx == b).mean() for b in range(bins) if (idx == b).any())), 4)


def nll(y: np.ndarray, p: np.ndarray) -> float:
    return float(-np.mean(np.log(np.clip(p[np.arange(len(y)), y], 1e-12, 1))))


# ---------------------------------------------------------------- combiners (fit on val rows only)

def fit_combiner(method: str, P: np.ndarray, y: np.ndarray):
    """P: (members, rows, classes) val probabilities. Returns weights, a stacker, or None (equal weights)."""
    if method == "vote_opt":
        pt = P[:, np.arange(len(y)), y]  # only the true-class probability enters the log loss

        def loss(theta):
            return -np.mean(np.log(np.clip(softmax(theta[None])[0] @ pt, 1e-12, 1)))

        return softmax(minimize(loss, np.zeros(len(P)), method="L-BFGS-B").x[None])[0]
    if method == "stack":
        return LogisticRegression(C=1.0, max_iter=3000).fit(stack_features(P), y)
    return None


def stack_features(P: np.ndarray) -> np.ndarray:
    return np.hstack([np.log(np.clip(p, EPS, 1)) for p in P])


def apply_combiner(method: str, fitted, P: np.ndarray) -> np.ndarray:
    if method == "stack":
        return softmax(fitted.decision_function(stack_features(P)))
    w = fitted if method == "vote_opt" else np.full(len(P), 1 / len(P))
    return np.tensordot(w, P, axes=1)


def run_config(method: str, names: list[str], members: dict, y: dict, folds: list) -> tuple[dict, object]:
    """Out-of-fold val probabilities, and test / shifted probabilities from the combiner fitted on all of val."""
    P = {s: np.stack([members[n]["probs"][s] for n in names]) for s in SPLITS}
    oof = np.zeros_like(P["val"][0])
    for tr, te in folds:
        oof[te] = apply_combiner(method, fit_combiner(method, P["val"][:, tr], y["val"][tr]), P["val"][:, te])
    fitted = fit_combiner(method, P["val"], y["val"])
    return {"val": oof, **{s: apply_combiner(method, fitted, P[s]) for s in SPLITS[1:]}}, fitted


def fit_temperature(p: np.ndarray, y: np.ndarray) -> float:
    logits = np.log(np.clip(p, EPS, 1))
    res = minimize_scalar(lambda t: nll(y, softmax(logits / np.exp(t))), bounds=(-3, 3), method="bounded")
    return float(np.exp(res.x))


def temper(p: np.ndarray, t: float) -> np.ndarray:
    return softmax(np.log(np.clip(p, EPS, 1)) / t)


# ---------------------------------------------------------------- main

def main(force: str | None = None) -> None:
    t_all = time.perf_counter()
    X, y = load_splits()  # base + extra features, ambiguous rows excluded, rows identical to common.load
    V = {s: add_noise_scaled(X[s][VIEWS["ctx"]].astype(float)) for s in X}  # every view's columns
    members = load_candidates()
    members.update(train_context_members(V, y))
    check_member_probs(members, V)

    v1 = joblib.load(MODELS / "pattern_v1.joblib")
    order = [list(v1.classes_).index(c) for c in CLASSES]
    baseline = report({s: v1.predict_proba(X[s][FEATURE_COLUMNS].to_numpy(dtype=float))[:, order] for s in SPLITS}, y)

    # 1) leaderboard of single members
    for m in members.values():
        m.update(report(m["probs"], y), size_mb=size_mb(m["model"]))
    ranked = sorted(members, key=lambda n: -members[n]["selection_score"])

    # diversity: correlation of val residuals (1 - P(true class)); near-duplicates are skipped in the diverse pool
    resid = np.stack([1 - members[n]["probs"]["val"][np.arange(len(y["val"])), y["val"]] for n in ranked])
    corr = np.corrcoef(resid)
    diverse = []
    for i, n in enumerate(ranked):
        if all(corr[i, ranked.index(d)] <= DUP_CORR for d in diverse):
            diverse.append(n)
    print("\nval residual correlation:\n" + pd.DataFrame(corr, ranked, ranked).round(2).to_string(), flush=True)
    print(f"diverse pool (|corr| <= {DUP_CORR}): {diverse}", flush=True)

    # 2) ensembles: soft vote (equal / optimised weights) and stacking over top-k of each pool
    groups = X["val"]["dma_id"].to_numpy()
    folds = list(GroupKFold(FOLDS).split(groups, groups=groups))
    configs = {}
    for n in ranked:
        configs[f"single:{n}"] = ("single", [n])
    for pool_name, pool in (("top", ranked), ("div", diverse)):
        for k in TOP_K:
            if k > len(pool):
                continue
            for method in ("vote_eq", "vote_opt", "stack"):
                key = (method, tuple(sorted(pool[:k])))
                if key not in {(c[0], tuple(sorted(c[1]))) for c in configs.values()}:
                    configs[f"{method}:{pool_name}{k}"] = (method, pool[:k])
    results = {}
    for cname, (method, names) in configs.items():
        if method == "single":
            probs, fitted = {s: members[names[0]]["probs"][s] for s in SPLITS}, None
        else:
            probs, fitted = run_config(method, names, members, y, folds)
        results[cname] = {"method": method, "members": names, "probs": probs, "fitted": fitted, **report(probs, y),
                          "size_mb": round(sum(members[n]["size_mb"] for n in names), 2)}
        r = results[cname]
        print(f"  {cname:28s} sel {r['selection_score']:.4f}  val {r['metrics']['val']['macro_f1']:.4f}  "
              f"shA {r['metrics']['shifted_A']['macro_f1']:.4f}  FA_A {r['metrics']['shifted_A']['false_alarm_rate']:.4f}  "
              f"ll_val {r['metrics']['val']['log_loss']:.4f}  {r['size_mb']} MB", flush=True)

    # 5) final choice among configs that fit the size budget: best selection_score; within TIE of it, fewer
    # shifted_A false alarms (to 0.001), then the simpler model
    complexity = {"single": 0, "vote_eq": 1, "vote_opt": 2, "stack": 3}
    shippable = {c: r for c, r in results.items() if r["size_mb"] < MAX_MB}
    best = max(r["selection_score"] for r in shippable.values())
    tied = {c: r for c, r in shippable.items() if r["selection_score"] >= best - TIE}
    min_fa = min(r["metrics"]["shifted_A"]["false_alarm_rate"] for r in tied.values())
    low_fa = {c: r for c, r in tied.items() if r["metrics"]["shifted_A"]["false_alarm_rate"] <= min_fa + 0.001}
    final_name = min(low_fa, key=lambda c: (len(low_fa[c]["members"]), complexity[low_fa[c]["method"]], -low_fa[c]["selection_score"]))
    over = sorted(c for c in results if c not in shippable)
    why = (f"{len(shippable)} of {len(results)} configs fit {MAX_MB} MB (over: {over}); best selection_score {best:.4f}; "
           f"{len(tied)} configs within {TIE} ({sorted(tied)}); of those, {len(low_fa)} within 0.001 of the "
           f"lowest shifted_A false-alarm rate {min_fa:.4f}; {final_name} is the simplest of them "
           f"({len(low_fa[final_name]['members'])} member(s), {low_fa[final_name]['method']}), selection_score {low_fa[final_name]['selection_score']:.4f}")
    if force:  # e.g. vote_eq:top3; the rule's own pick stays recorded in `why`
        assert force in shippable, f"{force} is not a shippable config"
        why += f"; OVERRIDDEN on the command line by {force}"
        final_name = force
    final = results[final_name]
    print(f"\nFINAL {final_name}: {why}", flush=True)

    # 3) calibration: temperature on val OOF probabilities
    T = fit_temperature(final["probs"]["val"], y["val"])
    cal = {s: temper(p, T) for s, p in final["probs"].items()}
    calibration = {"temperature": round(T, 4), **{s: {"ece_before": ece(y[s], final["probs"][s]), "ece_after": ece(y[s], cal[s]),
                                                      "log_loss_before": round(nll(y[s], final["probs"][s]), 4), "log_loss_after": round(nll(y[s], cal[s]), 4)}
                                                  for s in SPLITS}}
    print("calibration:", json.dumps(calibration), flush=True)

    # 4a) split conformal (LAC): thresholds from one half of val's DMAs, coverage everywhere else. Marginal LAC
    # guarantees 90% over all rows, which the top class alone already reaches here; class-conditional (Mondrian)
    # LAC guarantees it per true class, so rare surges get a set that includes them. The runtime uses the latter.
    dmas = np.unique(groups)
    cal_dmas = set(np.random.default_rng(SEED).permutation(dmas)[: len(dmas) // 2])
    in_cal = np.array([g in cal_dmas for g in groups])
    cp, cy = cal["val"][in_cal], y["val"][in_cal]

    def lac(scores: np.ndarray) -> float:
        n = len(scores)
        return round(1 - float(np.quantile(scores, min(1.0, np.ceil((n + 1) * COVERAGE) / n), method="higher")), 6)

    thresholds = {"marginal": lac(1 - cp[np.arange(len(cy)), cy]),
                  "class_conditional": [lac(1 - cp[cy == k, k]) for k in range(len(CLASSES))]}
    conformal = {"method": "LAC (score 1 - p_true), top class always included", "coverage_target": COVERAGE, "calibration_rows": int(in_cal.sum()),
                 "calibrated_on": "OOF calibrated probabilities of half of val's DMAs (the other half is reported as val_other_half)",
                 "runtime_uses": "class_conditional"}
    for variant, t in thresholds.items():
        conformal[variant] = {"threshold": t}
        for s, mask in (("val_other_half", ~in_cal), *((s, None) for s in SPLITS[1:])):
            p, yy = (cal["val"][mask], y["val"][mask]) if mask is not None else (cal[s], y[s])
            keep = p >= np.asarray(t)
            keep[np.arange(len(p)), p.argmax(1)] = True
            covered = keep[np.arange(len(yy)), yy]
            conformal[variant][s] = {"coverage": round(float(covered.mean()), 4), "mean_set_size": round(float(keep.sum(1).mean()), 3),
                                     "singleton_share": round(float((keep.sum(1) == 1).mean()), 4),
                                     "coverage_by_class": {c: round(float(covered[yy == i].mean()), 4) for i, c in enumerate(CLASSES)}}
    print("conformal:", json.dumps(conformal), flush=True)

    # 4b) member disagreement: spread of P(loss) across members, and how well it flags misclassified rows.
    # A single-member final has no spread of its own: the members of the best shippable multi-member config
    # ride along as zero-weight advisors, so the runtime can still report disagreement.
    team_name = max((c for c, r in shippable.items() if len(r["members"]) > 1), key=lambda c: shippable[c]["selection_score"])
    team = results[team_name]["members"]
    committee = final["members"] if len(final["members"]) > 1 else final["members"] + [n for n in team if n not in final["members"]]
    disagreement = {"committee": committee}
    for s in SPLITS:
        loss = np.stack([members[n]["probs"][s][:, LOSS_INDEX].sum(1) for n in committee])
        wrong = cal[s].argmax(1) != y[s]
        std, rng = loss.std(0), loss.max(0) - loss.min(0)
        disagreement[s] = {"error_rate": round(float(wrong.mean()), 4),
                           "auroc_std": round(float(roc_auc_score(wrong, std)), 4), "auroc_range": round(float(roc_auc_score(wrong, rng)), 4),
                           "auroc_1_minus_max_prob": round(float(roc_auc_score(wrong, 1 - cal[s].max(1))), 4),
                           "mean_std_correct": round(float(std[~wrong].mean()), 4), "mean_std_wrong": round(float(std[wrong].mean()), 4)}
    print("disagreement:", json.dumps(disagreement), flush=True)

    # 6) runtime object
    method = final["method"]
    weights = final["fitted"] if method == "vote_opt" else [1.0] + [0.0] * (len(committee) - 1) if method == "single" else None
    ens = PatternEnsemble([(n, members[n]["view"], members[n]["model"]) for n in committee],
                          weights=weights, stacker=final["fitted"] if method == "stack" else None,
                          temperature=T, conformal_threshold=thresholds["class_conditional"], coverage_target=COVERAGE,
                          metadata={"final_config": final_name, "combiner_method": method, "decision_members": final["members"],
                                    "disagreement_members": committee})
    if method == "single":
        ens.metadata["note"] = "the first member decides (weight 1); the others have weight 0 and only feed disagreement()"
    for s in SPLITS:  # the runtime reproduces the evaluated probabilities (val differs only by OOF vs full-val combiner)
        if s != "val" or method in ("single", "vote_eq"):
            assert np.abs(ens.predict_proba(V[s]) - cal[s]).max() < 1e-5, s

    # from raw rows: compute_extra inside the runtime must give the same answer as the precomputed corpus extras
    feat = pd.read_csv(CORPUS / "B" / "shifted_test_features.csv")
    raw = pd.read_csv(CORPUS / "B" / "shifted_test_raw.csv", usecols=RAW)
    assert (feat[["dma_id", "ts"]].to_numpy() == raw[["dma_id", "ts"]].to_numpy()).all()
    live = pd.concat([raw, feat[FEATURE_COLUMNS]], axis=1)
    from_raw = ens.predict_proba(live)[feat["label_ambiguous"].to_numpy() == 0]
    assert np.abs(from_raw - cal["shifted_B"]).max() < 1e-5, "raw path differs"
    rows = V["shifted_B"].iloc[:2000]
    spread = np.stack([members[n]["probs"]["shifted_B"][:2000, LOSS_INDEX].sum(1) for n in committee]).std(0)
    assert np.abs(ens.disagreement(rows) - spread).max() < 1e-6
    keep = cal["shifted_B"][:2000] >= np.asarray(thresholds["class_conditional"])
    keep[np.arange(2000), cal["shifted_B"][:2000].argmax(1)] = True
    assert ens.conformal_set(cal["shifted_B"][:2000]) == [[CLASSES[i] for i in np.flatnonzero(k)] for k in keep]
    print("  runtime reproduces every split, shifted_B from raw rows, disagreement and conformal sets", flush=True)

    latency = {}
    first = live[live["dma_id"].isin(live["dma_id"].unique()[:5])].iloc[:500]
    for label, frame in (("8_rows_features_given", V["test"].iloc[:8]), ("500_rows_features_given", V["test"].iloc[:500]),
                         ("500_rows_from_raw_incl_compute_extra", first)):
        times = []
        for _ in range(15):
            t0 = time.perf_counter()
            ens.predict_proba(frame)
            times.append(time.perf_counter() - t0)
        latency[label + "_ms"] = round(1000 * float(np.median(times)), 2)
    print("latency:", latency, flush=True)

    path = MODELS / "pattern_v2.joblib"
    joblib.dump(ens, path, compress=3)
    file_mb = path.stat().st_size / 2**20
    assert file_mb < MAX_MB, f"{file_mb:.1f} MB"
    reloaded = joblib.load(path)
    assert np.allclose(reloaded.predict_proba(V["shifted_B"].iloc[:2000]), cal["shifted_B"][:2000], atol=1e-6)

    # pattern_v2.json
    def brief(r):
        m = r["metrics"]
        return {**{f"{s}_macro_f1": m[s]["macro_f1"] for s in SPLITS}, "shifted_A_false_alarm": m["shifted_A"]["false_alarm_rate"],
                "shifted_B_false_alarm": m["shifted_B"]["false_alarm_rate"], "val_log_loss": m["val"]["log_loss"],
                "shifted_B_log_loss": m["shifted_B"]["log_loss"], "selection_score": r["selection_score"], "size_mb": r.get("size_mb")}

    out = {
        **ens.describe(),
        "protocol": "members fit on train; combiner, temperature and conformal threshold fit on val (5 DMA-grouped folds, val scores out-of-fold); "
                    "configs selected by common.selection_score on val (OOF) + shifted_A; test and shifted_B reported only",
        "final_choice": {"config": final_name, "method": method, "members": final["members"], "why": why,
                         "weights": None if method != "vote_opt" else dict(zip(final["members"], [round(float(w), 4) for w in final["fitted"]])),
                         "best_multi_member_config": {"config": team_name, "members": team, **brief(results[team_name]),
                                                      "per_class_f1_shifted_B": {c: v["f1"] for c, v in results[team_name]["metrics"]["shifted_B"]["per_class"].items()}}},
        "metrics": {s: metrics(y[s], cal[s]) for s in SPLITS},
        "metrics_note": "val is out-of-fold for the combiner; temperature does not change the predicted class, so F1 / false alarms equal the uncalibrated ones",
        "pattern_v1_baseline": {**brief(baseline), "metrics": baseline["metrics"]},
        "calibration": calibration,
        "conformal": conformal,
        "disagreement": disagreement,
        "latency": latency,
        "size_mb": round(file_mb, 2),
        "members_detail": {n: {k: members[n][k] for k in ("view", "family", "source", "fit_seconds", "inference_ms_per_1000_rows", "size_mb")}
                           | {"features": VIEWS[members[n]["view"]]} for n in committee},
        "leaderboard_members": {n: {**brief(members[n]), "source": members[n]["source"], "view": members[n]["view"]} for n in ranked},
        "leaderboard_ensembles": {c: {"method": r["method"], "members": r["members"], **brief(r)}
                                  for c, r in sorted(results.items(), key=lambda kv: -kv[1]["selection_score"])},
        "diversity": {"val_residual_correlation": pd.DataFrame(corr, ranked, ranked).round(3).to_dict(), "diverse_pool": diverse, "dup_corr": DUP_CORR},
        "seed": SEED,
    }
    (MODELS / "pattern_v2.json").write_text(json.dumps(out, indent=1))

    # markdown tables for LEADERBOARD.md
    def line(name, b):
        return (f"| {name} | {b['val_macro_f1']:.4f} | {b['test_macro_f1']:.4f} | {b['shifted_A_macro_f1']:.4f} | {b['shifted_B_macro_f1']:.4f} | "
                f"{b['shifted_A_false_alarm']:.4f} | {b['shifted_B_false_alarm']:.4f} | {b['val_log_loss']:.4f} | {b['shifted_B_log_loss']:.4f} | {b['selection_score']:.4f} |")

    head = "| candidate | val F1 | test F1 | shifted_A F1 | shifted_B F1 | FA shifted_A | FA shifted_B | log loss val | log loss shifted_B | selection |\n|---|---|---|---|---|---|---|---|---|---|"
    print("\n" + head)
    for n in ranked:
        print(line(n, out["leaderboard_members"][n]))
    print(line("pattern_v1 (baseline)", out["pattern_v1_baseline"]))
    print("\n" + head.replace("candidate", "ensemble"))
    for c, b in list(out["leaderboard_ensembles"].items())[:25]:
        print(line(f"{c} ({'+'.join(b['members'])})" if not c.startswith("single") else c, b))
    print(f"\nsize {file_mb:.2f} MB; done in {time.perf_counter() - t_all:.0f}s", flush=True)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else None)  # optional: a config name to ship instead of the rule's pick
