"""Render the accepted strips directly from the solver's two face trajectories."""
import json
from pathlib import Path

import matplotlib.pyplot as plt
from matplotlib.collections import PolyCollection
from matplotlib.ticker import MaxNLocator

results = Path(__file__).resolve().parents[2] / "docs/semianalytic-stages/results"
data = json.loads((results / "adaptive-blocks-map.json").read_text())
fig, axes = plt.subplots(2, 1, figsize=(9.2, 4.9), sharex=True, sharey=True, layout="constrained")
for ax, mode, title in zip(axes, ["original", "adaptive"],
                          ["Сжатие области от момента восстановления", "Границы по характеристикам с проверкой входящих данных"]):
    polys = [[(a, x), (a, y), (b, y1), (b, x1)] for a, b, x, y, _, x1, y1 in data[mode]]
    ax.add_collection(PolyCollection(polys, facecolors="#7663b5", edgecolors="none", antialiaseds=False))
    ax.set(xlim=(.28, .35), ylim=(.19, .328), ylabel=r"$x_1/L$")
    ax.set_title(title, loc="left", fontsize=11)
    ax.set_axisbelow(True)
    ax.grid(alpha=.2)
    ax.yaxis.set_major_locator(MaxNLocator(4))
axes[-1].set_xlabel(r"$t\,c_1/L$")
fig.savefig(results / "adaptive-blocks-map.png", dpi=160)
