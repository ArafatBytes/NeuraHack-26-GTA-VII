"""One chart sheet per intelligence layer, from snapshot.json (collect.py) and the shipped model cards.

  python analysis/plot.py
"""

import json
import textwrap
from collections import Counter
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from matplotlib.colors import LinearSegmentedColormap  # noqa: E402

HERE = Path(__file__).parent
MODELS = HERE.parent / "backend" / "app" / "models"
S = json.loads((HERE / "snapshot.json").read_text(encoding="utf-8"))
P = json.loads((MODELS / "pattern_v2.json").read_text(encoding="utf-8"))
A = json.loads((MODELS / "anomaly_v2.json").read_text(encoding="utf-8"))

INK, INK2, GRID, SURF = "#0b1f33", "#5b6b7c", "#e3e9f0", "#ffffff"
C = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]  # validated categorical order
GRAY = "#aab5c1"
FACTOR = {"risk": "#257de0", "impact": "#f2a600", "urgency": "#ee7fac", "corroboration": "#008a17"}  # frontend/src/index.css
BLUES = LinearSegmentedColormap.from_list("blues", ["#f4f8fd", "#cce3fd", "#84b9f3", "#338ced", "#1b64be", "#0e3d7e"])

plt.rcParams.update({
    "figure.facecolor": SURF, "axes.facecolor": SURF, "savefig.facecolor": SURF, "font.size": 10,
    "text.color": INK, "axes.labelcolor": INK2, "xtick.color": INK2, "ytick.color": INK2, "axes.edgecolor": GRID,
    "axes.titlesize": 11.5, "axes.titleweight": "bold", "axes.titlelocation": "left", "axes.titlepad": 10,
    "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.8,
    "axes.axisbelow": True, "legend.frameon": False, "legend.fontsize": 9,
})

CLASSES = P["classes"]
CL = {"normal": "Normal", "physical_loss_suspected": "Physical loss", "billing_artifact": "Billing artifact",
      "demand_surge": "Demand surge", "demand_plus_loss": "Demand + loss"}
STATES = list(S)
STATE_LABEL = {"Baseline": "Baseline", "A": "A\nbilling\nspike", "B": "B\nreport\nflood", "C": "C\nstale\npressure",
               "D": "D\ncombined\nstress", "E": "E\ncase\nclosure"}
BASE = S["Baseline"]
DMAS = [i["dma_id"] for i in BASE["queue"]]  # in baseline priority order
NAME = {i["dma_id"]: i["name"] for i in BASE["queue"]}
DMA_LABEL = [f"{NAME[d]}  {d[4:]}" for d in DMAS]


def save(fig, name: str, title: str, sub: str) -> None:
    h = fig.get_figheight()  # header spacing in inches, so short and tall sheets look the same
    fig.suptitle(title, x=0.01, ha="left", va="top", fontsize=16, fontweight="bold", color=INK, y=1 - 0.15 / h)
    fig.text(0.01, 1 - 0.55 / h, sub, ha="left", va="top", fontsize=10, color=INK2)
    fig.tight_layout(rect=(0, 0, 1, 1 - 0.95 / h))
    fig.savefig(HERE / name, dpi=160)
    plt.close(fig)
    print("wrote", name)


def bar_labels(ax, bars, fmt="{:.2f}", pad=0.01, horizontal=True):
    for b in bars:
        v = b.get_width() if horizontal else b.get_height()
        if not v:
            continue
        if horizontal:
            ax.text(v + pad, b.get_y() + b.get_height() / 2, fmt.format(v), va="center", fontsize=8, color=INK)
        else:
            ax.text(b.get_x() + b.get_width() / 2, v + pad, fmt.format(v), ha="center", va="bottom", fontsize=8, color=INK)


def below(ax, ncol=2):
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.13), ncol=ncol)


def heat(ax, M, rows, cols, title, text=None, vmax=1.0, cmap=BLUES):
    M = np.asarray(M, dtype=float)
    ax.imshow(M, cmap=cmap, vmin=0, vmax=vmax, aspect="auto")
    ax.set_xticks(range(len(cols)), cols, fontsize=8.5)
    ax.set_yticks(range(len(rows)), rows, fontsize=9)
    ax.grid(False)
    ax.tick_params(length=0)
    for s in ax.spines.values():
        s.set_visible(False)
    ax.set_xticks(np.arange(-0.5, len(cols)), minor=True)
    ax.set_yticks(np.arange(-0.5, len(rows)), minor=True)
    ax.grid(which="minor", color=SURF, linewidth=2)
    ax.tick_params(which="minor", length=0)
    for i in range(M.shape[0]):
        for j in range(M.shape[1]):
            t = text[i][j] if text else f"{M[i, j]:.2f}"
            ax.text(j, i, t, ha="center", va="center", fontsize=7.5, color=SURF if M[i, j] > 0.55 * vmax else INK, linespacing=1.15)
    ax.set_title(title)


def short(finding: str) -> str:
    return textwrap.fill(finding.replace("_", " "), 15)


def role_grid(role: str, key: str = "score"):
    M = [[S[s]["roles"][role]["dmas"][d][key] for s in STATES] for d in DMAS]
    T = [[f"{S[s]['roles'][role]['dmas'][d][key]:.2f}\n{short(S[s]['roles'][role]['dmas'][d]['finding'])}" for s in STATES] for d in DMAS]
    return M, T


def dumbbell(ax, labels, before, after, fmt, names=("pattern_v1", "pattern_v2 (shipped)")):
    y = np.arange(len(labels))
    for yi, b, a in zip(y, before, after):
        ax.plot([b, a], [yi, yi], color=GRID, linewidth=3, zorder=1)
        ax.text(a, yi - 0.28, fmt.format(a), ha="center", fontsize=8, color=INK)
        ax.text(b, yi + 0.42, fmt.format(b), ha="center", fontsize=8, color=INK2)
    ax.scatter(before, y, s=70, color=GRAY, zorder=2, label=names[0], edgecolor=SURF, linewidth=1.5)
    ax.scatter(after, y, s=70, color=C[0], zorder=3, label=names[1], edgecolor=SURF, linewidth=1.5)
    ax.set_yticks(y, labels)
    ax.set_ylim(len(labels) - 0.4, -0.7)
    ax.grid(axis="y", visible=False)


# ---------- 1. temporal role: pattern classifier, offline evaluation ----------

def fig_pattern():
    v1, v2 = P["pattern_v1_baseline"]["metrics"], P["metrics"]
    shipped = P["leaderboard_ensembles"][P["final_config"]]
    fig, ax = plt.subplots(2, 3, figsize=(18, 10.5))

    a = ax[0, 0]
    y = np.arange(len(CLASSES))
    b1 = a.barh(y + 0.2, [v1["shifted_B"]["per_class"][c]["f1"] for c in CLASSES], 0.38, color=GRAY, label="pattern_v1")
    b2 = a.barh(y - 0.2, [v2["shifted_B"]["per_class"][c]["f1"] for c in CLASSES], 0.38, color=C[0], label="pattern_v2 (shipped)")
    bar_labels(a, b1)
    bar_labels(a, b2)
    a.set_yticks(y, [CL[c] for c in CLASSES])
    a.invert_yaxis()
    a.set_xlim(0, 1.1)
    a.grid(axis="y", visible=False)
    a.set_xlabel("F1 score")
    a.set_title("F1 per pattern on Shifted B, the never seen corpus")
    below(a)

    splits = ["val", "test", "shifted_A", "shifted_B"]
    names = ["Validation", "Test", "Shifted A", "Shifted B"]
    dumbbell(ax[0, 1], names, [v1[s]["macro_f1"] for s in splits], [v2[s]["macro_f1"] for s in splits], "{:.3f}")
    ax[0, 1].set_xlim(0.76, 1.0)
    ax[0, 1].set_xlabel("Macro F1 (higher is better)")
    ax[0, 1].set_title("Macro F1 by data split")
    ax[0, 1].legend(loc="upper left")

    dumbbell(ax[0, 2], names, [v1[s]["false_alarm_rate"] * 100 for s in splits], [v2[s]["false_alarm_rate"] * 100 for s in splits], "{:.2f}%")
    ax[0, 2].set_xlim(-0.2, 2.8)
    ax[0, 2].set_xlabel("Normal days called a loss, % (lower is better)")
    ax[0, 2].set_title("False alarms: a crew sent out for nothing")
    ax[0, 2].legend(loc="upper right")

    cm = np.array(v2["shifted_B"]["confusion"], dtype=float)
    norm = cm / cm.sum(axis=1, keepdims=True)
    heat(ax[1, 0], norm, [CL[c] for c in CLASSES], [textwrap.fill(CL[c], 9) for c in CLASSES],
         "Confusion on Shifted B (share of each true pattern)",
         text=[[f"{norm[i, j]:.0%}\n{int(cm[i, j]):,}" if cm[i, j] else "" for j in range(5)] for i in range(5)])
    ax[1, 0].set_ylabel("True pattern")
    ax[1, 0].set_xlabel("Predicted pattern")

    a = ax[1, 1]
    cc = P["conformal"]["class_conditional"]
    target = P["conformal"]["coverage_target"]
    y = np.arange(len(CLASSES))
    for split, col, off, lab in (("test", C[0], -0.15, "Test"), ("shifted_B", C[1], 0.15, "Shifted B")):
        vals = [cc[split]["coverage_by_class"][c] for c in CLASSES]
        a.scatter(vals, y + off, s=70, color=col, label=lab, zorder=3, edgecolor=SURF, linewidth=1.5)
        for v, yy in zip(vals, y + off):
            a.text(v - 0.012, yy, f"{v:.0%}", ha="right", va="center", fontsize=8, color=INK)
    a.axvline(target, color=INK2, linestyle=(0, (4, 3)), linewidth=1.2)
    a.text(target + 0.004, -0.6, f"{target:.0%} target", fontsize=8.5, color=INK2)
    a.set_yticks(y, [CL[c] for c in CLASSES])
    a.set_ylim(len(CLASSES) - 0.5, -0.8)
    a.set_xlim(0.66, 1.02)
    a.grid(axis="y", visible=False)
    a.set_xlabel("Share of days whose true pattern is inside the prediction set")
    a.set_title("Prediction set coverage per pattern")
    a.legend(loc="lower left")

    a = ax[1, 2]
    lb = P["leaderboard_members"]
    base = [k for k, m in lb.items() if not m["view"].startswith("ctx")]
    ctx = [k for k, m in lb.items() if m["view"].startswith("ctx")]
    for keys, col, lab in ((base, GRAY, "Members on the 13 base features"), (ctx, C[2], "Members with context features")):
        a.scatter([lb[k]["shifted_B_false_alarm"] * 100 for k in keys], [lb[k]["shifted_B_macro_f1"] for k in keys],
                  s=55, color=col, label=lab, edgecolor=SURF, linewidth=1.2, zorder=2)
    v1b = P["pattern_v1_baseline"]
    a.scatter(v1b["shifted_B_false_alarm"] * 100, v1b["shifted_B_macro_f1"], s=110, marker="D", color=C[1], label="pattern_v1 (old)", zorder=3, edgecolor=SURF)
    a.scatter(shipped["shifted_B_false_alarm"] * 100, shipped["shifted_B_macro_f1"], s=260, marker="*", color=C[0],
              label=f"pattern_v2 shipped ({P['final_config']})", zorder=4, edgecolor=SURF)
    a.set_xlabel("False alarms on Shifted B, % (lower is better)")
    a.set_ylabel("Macro F1 on Shifted B")
    a.set_title(f"Model tournament: {len(lb)} members, top left wins")
    a.legend(loc="center right")

    save(fig, "01_temporal_pattern_model.png", "Temporal role  |  pattern classifier pattern_v2",
         f"Offline evaluation from backend/app/models/pattern_v2.json. Shifted B ({v2['shifted_B']['rows']:,} DMA days, generator seed never used "
         "in training or selection) is the honest out of distribution number. Synthetic data.")


# ---------- 2. temporal role: anomaly detector, offline evaluation ----------

def fig_anomaly():
    m = A["metrics"]
    dets = [("iforest", "Isolation forest (shipped)"), ("ensemble_equal_weights", "Equal weight blend of 5"), ("lof", "Local outlier factor"),
            ("mcd", "Robust covariance"), ("cusum", "CUSUM rule"), ("abs_robust_z", "Robust z rule"), ("baseline_iforest_v1", "iforest_v1 (old)")]
    fig, ax = plt.subplots(1, 3, figsize=(18, 6.2))

    a = ax[0]
    y = np.arange(len(dets))
    for split, col, off, lab in (("test", C[0], -0.15, "Test"), ("shifted_B", C[1], 0.15, "Shifted B")):
        vals = [m[split][k]["auroc"] for k, _ in dets]
        a.scatter(vals, y + off, s=65, color=col, label=lab, zorder=3, edgecolor=SURF, linewidth=1.3)
        for v, yy in zip(vals, y + off):
            a.text(v + 0.006, yy, f"{v:.3f}", va="center", fontsize=8, color=INK)
    a.set_yticks(y, [n for _, n in dets])
    a.set_ylim(len(dets) - 0.5, -0.6)
    a.set_xlim(0.78, 1.02)
    a.grid(axis="y", visible=False)
    a.set_xlabel("AUROC, unusual day vs normal day")
    a.set_title("How well each detector separates unusual days")
    a.legend(loc="lower left")

    a = ax[1]
    cls = [c for c in CLASSES if c != "normal"]
    y = np.arange(len(cls))
    old = [m["shifted_B"]["baseline_iforest_v1"]["auroc_by_class"][c] for c in cls]
    new = [m["shifted_B"]["iforest"]["auroc_by_class"][c] for c in cls]
    bar_labels(a, a.barh(y + 0.2, old, 0.38, color=GRAY, label="iforest_v1 (old)"), "{:.3f}")
    bar_labels(a, a.barh(y - 0.2, new, 0.38, color=C[0], label="anomaly_v2 (shipped)"), "{:.3f}")
    a.axvline(0.5, color=INK2, linestyle=(0, (4, 3)), linewidth=1)
    a.text(0.505, len(cls) - 0.45, "coin flip", fontsize=8, color=INK2)
    a.set_yticks(y, [CL[c] for c in cls])
    a.invert_yaxis()
    a.set_xlim(0, 1.12)
    a.grid(axis="y", visible=False)
    a.set_xlabel("AUROC on Shifted B")
    a.set_title("Per pattern: small demand surges stay hard")
    below(a)

    a = ax[2]
    for k, n in dets:
        r = m["shifted_B"][k]
        if "false_alarm_at_p99" not in r:  # iforest_v1's card predates the p99 cut
            continue
        col = C[0] if k == "iforest" else GRAY
        a.scatter(r["false_alarm_at_p99"] * 100, r["recall_at_p99"], s=90 if col != GRAY else 55, color=col, zorder=3, edgecolor=SURF, linewidth=1.3)
        a.annotate(n, (r["false_alarm_at_p99"] * 100, r["recall_at_p99"]), xytext=(6, 4), textcoords="offset points", fontsize=8, color=INK)
    a.set_xlabel("False alarms at the 1 in 100 threshold, % of normal days")
    a.set_ylabel("Share of unusual days caught")
    a.set_ylim(0, 1)
    a.set_title("Catch rate vs false alarms at the p99 cut, Shifted B")

    save(fig, "02_temporal_anomaly_detector.png", "Temporal role  |  anomaly detector anomaly_v2",
         "Offline evaluation from backend/app/models/anomaly_v2.json. Answers \"is this DMA day unusual at all\", "
         "separate from the pattern classifier. Synthetic data.")


# ---------- 3. temporal role on the platform data ----------

def fig_temporal_live():
    fig, ax = plt.subplots(1, 3, figsize=(21, 7.2), gridspec_kw={"width_ratios": [1.5, 1, 0.95]})
    M, T = role_grid("temporal")
    heat(ax[0], M, DMA_LABEL, [STATE_LABEL[s] for s in STATES], "Loss score and pattern per DMA, each scenario", text=T)

    a = ax[1]
    left = np.zeros(len(DMAS))
    for i, c in enumerate(CLASSES):
        vals = np.array([(BASE["roles"]["temporal"]["dmas"][d]["details"].get("probs") or {}).get(c, 0.0) for d in DMAS])
        a.barh(range(len(DMAS)), vals, left=left, color=C[i], label=CL[c], edgecolor=SURF, linewidth=1)
        left += vals
    a.set_yticks(range(len(DMAS)), DMA_LABEL, fontsize=9)
    a.invert_yaxis()
    a.set_xlim(0, 1)
    a.grid(axis="y", visible=False)
    a.set_xlabel("Probability")
    a.set_title("Pattern probabilities, baseline")
    a.legend(loc="upper center", bbox_to_anchor=(0.5, -0.1), ncol=3)

    a = ax[2]
    x = np.arange(len(STATES))
    v = [S[s]["validation"] for s in STATES]
    for off, key, col, lab in ((-0.27, "scored", GRAY, "Tagged rows"), (0, "correct", C[0], "Pattern correct"), (0.27, "in_set", C[2], "Inside prediction set")):
        bar_labels(a, a.bar(x + off, [r[key] for r in v], 0.26, color=col, label=lab), "{:.0f}", pad=0.08, horizontal=False)
    a.set_xticks(x, ["Base" if s == "Baseline" else s for s in STATES])
    a.set_ylim(0, max(r["scored"] for r in v) + 1.5)
    a.grid(axis="x", visible=False)
    a.set_ylabel("Rows")
    a.set_title("Organizer tag check")
    a.set_xlabel("Scenario")
    a.legend(loc="upper left", ncol=1)

    save(fig, "03_temporal_live.png", "Temporal role  |  results on the platform data",
         "Every role, fusion and validation rerun from a fresh Data_Pack baseline, then once per scenario A to E (collect.py). "
         "Few tagged rows exist, so the right panel is a sanity check, not a benchmark.")


# ---------- 4. hydraulic role ----------

def fig_hydraulic():
    fig, ax = plt.subplots(1, 3, figsize=(20, 7.2), gridspec_kw={"width_ratios": [1.5, 1.5, 0.9]})
    M, T = role_grid("hydraulic")
    heat(ax[0], M, DMA_LABEL, [STATE_LABEL[s] for s in STATES], "Hydraulic stress score per DMA", text=T)
    M = [[S[s]["roles"]["hydraulic"]["dmas"][d]["confidence"] for s in STATES] for d in DMAS]
    heat(ax[1], M, ["" for _ in DMAS], [STATE_LABEL[s] for s in STATES], "Confidence: falls when the pressure feed goes stale (C)")

    a = ax[2]
    y = np.arange(len(DMAS))
    comp = [BASE["roles"]["hydraulic"]["dmas"][d]["details"].get("components") or {} for d in DMAS]
    bar_labels(a, a.barh(y - 0.2, [c.get("pressure", 0) for c in comp], 0.38, color=C[0], label="Pressure event"))
    bar_labels(a, a.barh(y + 0.2, [c.get("work_orders", 0) for c in comp], 0.38, color=C[1], label="Open work orders"))
    a.set_yticks(y, ["" for _ in DMAS])
    a.invert_yaxis()
    a.set_xlim(0, 1.15)
    a.grid(axis="y", visible=False)
    a.set_xlabel("Component weight, baseline")
    a.set_title("What drives the score")
    a.legend(loc="lower right")

    save(fig, "04_hydraulic.png", "Hydraulic role  |  pressure events, sensor feeds and work orders",
         "Score and confidence per DMA on the baseline and each scenario. DMAs without a pressure sensor carry low confidence by design.")


# ---------- 5. citizen report role ----------

def fig_reports():
    B = S["B"]
    reps = B["reports"]["items"]
    fig, ax = plt.subplots(2, 3, figsize=(19, 11))

    a = ax[0, 0]
    y = np.arange(len(DMAS))
    det = [B["roles"]["reports"]["dmas"][d]["details"] for d in DMAS]
    bar_labels(a, a.barh(y - 0.2, [d.get("raw", 0) for d in det], 0.38, color=GRAY, label="Raw reports"), "{:.0f}", pad=0.08)
    bar_labels(a, a.barh(y + 0.2, [d.get("effective", 0) for d in det], 0.38, color=C[0], label="Effective after duplicates"), "{:.1f}", pad=0.08)
    a.set_yticks(y, DMA_LABEL, fontsize=9)
    a.invert_yaxis()
    a.grid(axis="y", visible=False)
    a.set_xlabel("Reports in the last 6 h")
    a.set_title("Report flood (B): raw vs effective count")
    a.legend(loc="lower right")

    langs = sorted({r["language_supplied"] or "none" for r in reps} | {r["language_detected"] or "none" for r in reps})
    cnt = Counter((r["language_supplied"] or "none", r["language_detected"] or "none") for r in reps)
    M = [[cnt[(s, d)] for d in langs] for s in langs]
    heat(ax[0, 1], M, langs, langs, f"Language: supplied vs detected ({len(reps)} reports)",
         text=[[str(v) if v else "" for v in row] for row in M], vmax=max(max(r) for r in M))
    ax[0, 1].set_ylabel("Supplied with the report")
    ax[0, 1].set_xlabel("Detected from the text")

    a = ax[0, 2]
    cats = Counter(r["category"] for r in reps).most_common()
    bar_labels(a, a.barh(range(len(cats)), [n for _, n in cats], 0.6, color=C[2]), "{:.0f}", pad=0.08)
    a.set_yticks(range(len(cats)), [c.replace("_", " ") for c, _ in cats])
    a.invert_yaxis()
    a.grid(axis="y", visible=False)
    a.set_xlabel("Reports")
    a.set_title("Complaint category")

    a = ax[1, 0]
    geo = Counter(f"{(r['geo'] or {}).get('method')}, {(r['geo'] or {}).get('status')}" for r in reps).most_common()
    bar_labels(a, a.barh(range(len(geo)), [n for _, n in geo], 0.6, color=C[6]), "{:.0f}", pad=0.08)
    a.set_yticks(range(len(geo)), [g for g, _ in geo])
    a.invert_yaxis()
    a.grid(axis="y", visible=False)
    a.set_xlabel("Reports")
    a.set_title("How each report was placed in a DMA")

    a = ax[1, 1]
    dd = B["reports"]["dedup"]
    bars = a.bar(["Precision", "Recall"], [dd["precision"], dd["recall"]], 0.5, color=[C[0], C[1]])
    bar_labels(a, bars, horizontal=False)
    a.set_ylim(0, 1.1)
    a.grid(axis="x", visible=False)
    a.set_title("Duplicate detection vs the pack's own marks")
    a.text(0.5, -0.17, f"{dd['inferred_links']} links inferred, {dd['inferred_confirmed_by_explicit']} confirmed by the pack's {dd['explicit_links']} explicit links.\n"
           "The pack marks some duplicates and not others, so precision is a lower bound.",
           transform=a.transAxes, ha="center", va="top", fontsize=8.5, color=INK2)

    M, T = role_grid("reports")
    heat(ax[1, 2], M, [d[4:] for d in DMAS], [STATE_LABEL[s] for s in STATES], "Report score per DMA, each scenario", text=T)

    save(fig, "05_citizen_reports.png", "Citizen report role  |  Bangla, English and Banglish complaints",
         "Panels 1 to 5 use scenario B (the report flood, all reports in the store). Last panel: the role's score on the baseline and every scenario.")


# ---------- 6. impact role ----------

def fig_impact():
    fig, ax = plt.subplots(1, 2, figsize=(19, 7.2), gridspec_kw={"width_ratios": [1, 1.2]})
    a = ax[0]
    parts = [("population", "Population"), ("critical_sites", "Critical sites nearby"), ("volume", "Water lost"), ("pipe_km", "Pipe length"), ("urgency", "Urgency")]
    left = np.zeros(len(DMAS))
    for i, (k, n) in enumerate(parts):
        vals = np.array([(BASE["roles"]["impact"]["dmas"][d]["details"].get("contributions") or {}).get(k, 0.0) for d in DMAS])
        a.barh(range(len(DMAS)), vals, left=left, color=C[i], label=n, edgecolor=SURF, linewidth=1.5)
        left += vals
    for yi, v in enumerate(left):
        a.text(v + 0.01, yi, f"{v:.2f}", va="center", fontsize=8.5, color=INK)
    a.set_yticks(range(len(DMAS)), DMA_LABEL, fontsize=9)
    a.invert_yaxis()
    a.set_xlim(0, 1)
    a.grid(axis="y", visible=False)
    a.set_xlabel("Impact score, split by what adds to it (baseline)")
    a.set_title("Who gets hurt if the problem is real")
    a.legend(loc="lower right")

    M, T = role_grid("impact")
    heat(ax[1], M, ["" for _ in DMAS], [STATE_LABEL[s] for s in STATES], "Impact score per DMA, each scenario", text=T)
    save(fig, "06_impact.png", "Impact role  |  population, hospitals and schools, lost volume, urgency",
         "Score = 0.6 x impact + 0.4 x urgency. Scenario E closes the Mohammadpur leak order, so its urgency drops.")


# ---------- 7. fusion layer: the ranked queue ----------

def fig_fusion():
    fig, ax = plt.subplots(1, 3, figsize=(21, 7.4), gridspec_kw={"width_ratios": [1.25, 1, 1]})
    a = ax[0]
    q = {i["dma_id"]: i for i in BASE["queue"]}
    left = np.zeros(len(DMAS))
    for k in FACTOR:
        vals = np.array([next(f["contribution"] for f in q[d]["factors"] if f["key"] == k) for d in DMAS])
        a.barh(range(len(DMAS)), vals, left=left, color=FACTOR[k], label=k.capitalize(), edgecolor=SURF, linewidth=1.5)
        left += vals
    a.scatter([q[d]["priority"] for d in DMAS], range(len(DMAS)), marker="|", s=380, color=INK, linewidths=2.2, zorder=4, label="Final priority")
    for yi, d in enumerate(DMAS):
        a.text(max(left[yi], q[d]["priority"]) + 0.015, yi, f"{q[d]['priority']:.2f}", va="center", fontsize=8.5, color=INK)
    a.set_yticks(range(len(DMAS)), [f"#{q[d]['rank']}  {l}" for d, l in zip(DMAS, DMA_LABEL)], fontsize=9)
    a.invert_yaxis()
    a.set_xlim(0, 1)
    a.grid(axis="y", visible=False)
    a.set_xlabel("Weighted factor contributions; black tick = after the confidence damper")
    a.set_title("Why each DMA ranks where it does (baseline)")
    a.legend(loc="lower right")

    rank = {s: {i["dma_id"]: i for i in S[s]["queue"]} for s in STATES}
    M = [[rank[s][d]["priority"] for s in STATES] for d in DMAS]
    T = [[f"#{rank[s][d]['rank']}  {rank[s][d]['priority']:.2f}\n{short(rank[s][d]['pattern'])}" for s in STATES] for d in DMAS]
    heat(ax[1], M, ["" for _ in DMAS], [STATE_LABEL[s] for s in STATES], "Rank, priority and pattern, each scenario", text=T)

    M = [[rank[s][d]["confidence"] for s in STATES] for d in DMAS]
    T = [[f"{rank[s][d]['confidence']:.2f}" + ("\nreview" if rank[s][d]["review_required"] else "") for s in STATES] for d in DMAS]
    heat(ax[2], M, ["" for _ in DMAS], [STATE_LABEL[s] for s in STATES], "Confidence; \"review\" = a person must check first", text=T)

    save(fig, "07_fusion_queue.png", "Fusion layer  |  the ranked investigation queue",
         "priority = (0.40 risk + 0.25 impact + 0.20 urgency + 0.15 corroboration) x (0.6 + 0.4 x confidence). Rows sorted by baseline rank.")


if __name__ == "__main__":
    for f in (fig_pattern, fig_anomaly, fig_temporal_live, fig_hydraulic, fig_reports, fig_impact, fig_fusion):
        f()
