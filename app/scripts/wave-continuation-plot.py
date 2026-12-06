"""Build the stage 13 figure from its numerical report, using matplotlib."""
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.collections import PolyCollection

results = Path(__file__).resolve().parents[2] / "docs/semianalytic-stages/results"
report = json.loads((results / "wave-continuation.json").read_text())
demo = report["demoRuns"][-1]["persistent"]
fig, grid = plt.subplots(2, 2, figsize=(11.6, 8), layout="constrained")
axes = grid.flatten()
fig.suptitle("Сохранённая простая волна", fontsize=16)
ax = axes[0]
areas = demo["areas"]
longest = max(demo["lifetimes"], key=lambda q: q["end"] - q["born"])
rectangles = [[(a["t0"], a["x0"]), (a["t1"], a["x0"]),
               (a["t1"], a["x1"]), (a["t0"], a["x1"])] for a in areas]
colors = ["#b64719" if a["id"] == longest["id"] else "#7573ac" for a in areas]
ax.add_collection(PolyCollection(rectangles, facecolors=colors, edgecolors="face", linewidths=.24))
ax.autoscale_view()
ax.set(title="Участки продолжения, 800 ячеек/L", xlabel="Время t", ylabel="Координата x/L")
ax.plot([], [], linewidth=6, color="#b64719", label="Самый длительный профиль")
ax.plot([], [], linewidth=6, color="#7573ac", label="Остальные профили")
ax.legend(frameon=False, loc="upper left", fontsize=9)
ax = axes[1]
for family, label, color, marker in [("slow", "Медленный веер", "#126778", "o"),
                                      ("fast", "Быстрый веер", "#794780", "s")]:
    series = [k for k in report["known"] if k["family"] == family]
    ax.plot([k["n"] for k in series], [k["errorAtAge"] for k in series],
            color=color, marker=marker, label=label)
ax.set_yscale("log")
ax.set_xticks([12, 24, 48])
ax.set(title="Сравнение с автомодельным решением", xlabel="Число исходных ячеек",
       ylabel="Средняя по участку ошибка состояния")
ax.legend(frameon=False)
ax = axes[2]
for family, label, color in [("slow", "Медленный веер", "#126778"), ("fast", "Быстрый веер", "#794780")]:
    series = next(k for k in report["known"] if k["family"] == family and k["n"] == 48)
    ax.plot([.12 * h["age"] / series["atAge"] for h in series["history"]],
            [h["meanError"] for h in series["history"]], color=color, label=label)
ax.set(title="Ошибка в течение жизни профиля, 48 ячеек",
       xlabel="Возраст профиля, C(t − t₀) / ширина исходного участка",
       ylabel="Средняя по участку ошибка состояния")
ax.ticklabel_format(axis="y", style="sci", scilimits=(0, 0))
ax.legend(frameon=False)
ax = axes[3]
for k, label, color, offset in [("refit", "Подбор на каждом шаге", "#9ba2ad", -.17),
                                ("persistent", "Сохранённый профиль", "#475d9b", .17)]:
    points = [r[k] for r in report["demoRuns"]]
    fractions = [100 * r["analyticUpdates"] / (r["analyticUpdates"] + r["numericUpdates"]) for r in points]
    ax.bar([i + offset for i in range(len(points))], fractions, width=.32, color=color, label=label)
ax.set_xticks([0, 1], [str(r["cellsPerL"]) for r in report["demoRuns"]])
ax.set(title="Доля обновлений по профилю", xlabel="Ячеек на единицу длины", ylabel="Обновления, %")
ax.legend(frameon=False)
for ax in axes:
    ax.grid(color="#dde1e5", linewidth=.6)
    ax.set_axisbelow(True)
    ax.spines[["top", "right"]].set_visible(False)
fig.savefig(results / "wave-continuation.png", dpi=160)
