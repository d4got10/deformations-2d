"""Rebuild the published convergence plot from the stage 15 measurements."""
import json
import re
from pathlib import Path

import matplotlib as mpl
import matplotlib.pyplot as plt
from matplotlib.ticker import NullFormatter

app = Path(__file__).resolve().parents[1]
data = json.loads((app.parent / "docs/semianalytic-stages/results/special-states.json").read_text())
ref = data["ramp"]["reference"]
chart = data["forecasts"]
fv = data["fv"]
mpl.rcParams.update({"svg.hashsalt": "shock-birth-stage-15", "svg.fonttype": "none", "font.size": 11})
fig, axes = plt.subplots(2, 1, figsize=(6.4, 7), layout="constrained")
fig.suptitle("Рождение скачка при плавной нагрузке", fontsize=17, weight="bold")
for ax, samples, grid, title in [
    (axes[0], chart, [s["cells"] for s in chart], "По средним непрерывной волны при t = 0,017"),
    (axes[1], [s["fvPrediction"] for s in fv], [s["N"] for s in fv], "По решению методом конечных объёмов при t = 0,08"),
]:
    for key, symbol, style in [("time", "t", "o-"), ("x", "x", "s--")]:
        errors = [abs(s[key] - ref[key]) for s in samples]
        ax.loglog(grid, errors, style, label=f"Ошибка {symbol}", linewidth=1.7, markersize=6,
                  markerfacecolor="white")
    ax.set_xticks(grid, [str(n) for n in grid])
    ax.xaxis.set_minor_formatter(NullFormatter())
    ax.set_xlabel("Число ячеек в профиле" if ax is axes[0] else "Число ячеек на отрезке [0; 0,52]")
    ax.set_ylabel("Абсолютная ошибка")
    ax.set_title(title, fontsize=12, loc="left")
    ax.grid(alpha=.25, which="major")
    ax.legend()
axes[0].text(.02,.05,"Ориентир: t* = 0,14052102;  x* = 0,12832622",transform=axes[0].transAxes,fontsize=10)
target = app / "public/studies/shock-birth.svg"
target.parent.mkdir(parents=True, exist_ok=True)
fig.savefig(target, metadata={"Date": None, "Title": "Сходимость прогноза рождения скачка",
                             "Description": "Ошибки времени и глубины первого пересечения для гладкой нагрузки в материале 2."})
# Matplotlib separates SVG path commands with whitespace at line endings.
svg = re.sub(r'width="[\d.]+pt" height="[\d.]+pt"', 'width="100%" height="auto"', target.read_text(), count=1)
target.write_text("\n".join(line.rstrip() for line in svg.splitlines()) + "\n")
