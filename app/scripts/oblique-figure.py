"""Vector figure and consistency checks for the §2.4.2 loading path."""
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
matplotlib.rcParams["svg.fonttype"] = "none"
matplotlib.rcParams["svg.hashsalt"] = "dudko-oblique-v1"
import matplotlib.pyplot as plt
from matplotlib.ticker import ScalarFormatter

root = Path(__file__).resolve().parents[1] / "public" / "studies"
data = json.loads((root / "oblique-map.json").read_text())
rows, (lo, hi) = data["points"], data["roots"]
assert len({r["k"] for r in rows}) == len(rows) and lo < 0 < hi
for r in rows:
    expected = "shock" if lo < r["k"] < hi else "fan"
    for s in [r["semi"], *r["fronts"]]:
        assert s["ordered"] and not s["warnings"] and s["boundaryError"] < 2e-10
        assert s["rh"] < 1e-9 and s["minD"] > -1e-12
        assert [w["type"] for w in s["waves"] if w["family"] == "slow"] == [expected]
    for series in (r["fv"], r["cleFV"]):
        assert all(s["errors"][0] > t["errors"][0] for s,t in zip(series,series[1:]))
    assert r["cle"]["wall"][0] == rows[0]["cle"]["wall"][0]

fig, axes = plt.subplots(2, 1, figsize=(8, 6.8), sharex=True, layout="constrained")
xs = [r["k"] for r in rows]
sample = next(r for r in rows if r["k"] == 0)
for key, label, col in [("semi","Мясников–Олейников","#ad4b34"),("cle","Curnier–He–Zysset","#316699")]:
    values = [1e5 * (r[key]["wall"][0] - sample[key]["wall"][0]) for r in rows]
    axes[0].plot(xs,values,".-",lw=1.7,color=col,label=label)
if "firstCell" in sample["fv"][-1]:
    axes[0].scatter(xs,[1e5*(r["fv"][-1]["firstCell"][0]-sample["fv"][-1]["firstCell"][0]) for r in rows],
                    facecolors="none",edgecolors="#292929",s=26,label="МО, конечные объёмы (480 ячеек)")
axes[0].set_ylabel("Изменение p у границы, ×10⁻⁵")
axes[0].set_title("Продольный отклик при фиксированной нормальной скорости",loc="left")
axes[0].legend(frameon=False)
for r in rows:
    s=next(w for w in r["semi"]["waves"] if w["family"]=="slow")
    color="#247c73" if s["type"]=="fan" else "#ad4b34"
    axes[1].plot([r["k"]]*2,[s["back"],s["front"]],color=color,lw=2)
    axes[1].scatter(r["k"],s["front"],s=12,color=color,marker="o")
    if s["type"]=="fan":
        axes[1].scatter(r["k"],s["back"],s=18,edgecolor=color,facecolor="white")
axes[1].plot([],[],"o-",color="#247c73",label="Границы веера")
axes[1].plot([],[],"o",color="#ad4b34",label="Скорость скачка")
axes[1].axvspan(lo,hi,color="#ad4b34",alpha=.10)
for t in (lo,hi): axes[1].axvline(t,color="#888",ls=":",lw=1)
axes[1].set(xlabel="Множитель касательной скорости k",ylabel="Скорость / c₁")
axes[1].set_title("Медленная волна в модели Мясникова–Олейникова",loc="left")
axes[1].legend(frameon=False,loc="lower left")
for a in axes:
    a.grid(axis="y",alpha=.2)
    a.spines[["top","right"]].set_visible(False)
    a.yaxis.set_major_formatter(ScalarFormatter(useOffset=False))
figure_path = root / "oblique-response.svg"
fig.savefig(figure_path,metadata={"Date":None},bbox_inches="tight")
figure_path.write_text("\n".join(line.rstrip() for line in figure_path.read_text().splitlines()) + "\n")
