"""Rebuild the local profiles and the independent final-time comparison for stage 16."""
import gzip
import json
import re
from pathlib import Path

import matplotlib as mpl
import matplotlib.pyplot as plt
from matplotlib.ticker import MaxNLocator

app = Path(__file__).resolve().parents[1]
directory = app.parent / "docs/semianalytic-stages/results"


def read(name):
    with gzip.open(directory / f"difficult-case-{name}.json.gz", "rt") as f:
        return json.load(f)


data = read("snapshots")
archived = read("replay")
prior = read("stage15")
mpl.rcParams.update({"svg.hashsalt": "difficult-case-stage-16", "svg.fonttype": "none", "font.size": 11})
fig, axes = plt.subplots(3, 1, figsize=(7.2, 9.3), layout="constrained")
fig.suptitle("Два импульса в материале 2", fontsize=18, weight="bold")
blue, orange, grey = "#175a97", "#ac470b", "#515c68"


def profile(ax, frame, label, color, style):
    ax.plot(frame["xs"], frame["W"][1::4], color=color, linestyle=style, label=label,
            linewidth=1.8, marker="." if style == "--" else None, markersize=4)


def local(ax, frozen, around, xlim, title):
    event = frozen["failure"]
    before = around.get("at", around["before"])
    after = around["after"]
    profile(ax, frozen["aroundFailure"]["at"], f'Старая версия, t = {event["t"]:.5f}', grey, "--")
    profile(ax, before, f'Текущая, t = {before["t"]:.5f}', blue, "-")
    profile(ax, after, f'Текущая, t = {after["t"]:.5f}', orange, "-")
    ax.axvline(event["x"], color=grey, linewidth=1, linestyle=":")
    ax.set_xlim(xlim)
    # Scale to local data; the entire half-space also contains larger pulse peaks.
    values = [w for f in [frozen["aroundFailure"]["at"], before, after]
              for x, w in zip(f["xs"], f["W"][1::4]) if xlim[0] <= x <= xlim[1]]
    span = max(values) - min(values)
    ax.set_ylim(min(values)-.1*span, max(values)+.16*span)
    ax.set_title(title, fontsize=12.5, loc="left")
    ax.ticklabel_format(axis="y", style="sci", scilimits=(-2, 2))
    ax.legend(fontsize=9, loc="best", framealpha=.94)


local(axes[0], archived, data["aroundHistoricalTime"], (0, .03),
      "Архивная остановка после разгрузки границы")
local(axes[1], prior, data["aroundConversion"], (.132, .177),
      "Перестройка медленной волны вблизи x₁/L = 0,15501")
ax = axes[2]
profiles = data["finalProfiles"]
dx = profiles["dx"]
x = [(i+.5)*dx for i in range(len(profiles["hybrid"]))]
ax.step(x, [row[1] for row in profiles["hybrid"]], where="mid", color=blue,
        label="Полуаналитический, 100 ячеек/L", linewidth=1.8)
reference = profiles["references"][-1]
ax.step(x, [row[1] for row in reference["means"]], where="mid", color=orange,
        label=f'Конечные объёмы, {reference["cellsPerL"]} ячеек/L', linestyle="--", linewidth=1.7)
ax.set(xlim=(0, .34), title="Итоговый профиль при t = 0,5, средние на интервалах 0,01 L")
ax.title.set_fontsize(12)
ax.legend(fontsize=9)
for ax in axes:
    ax.set(xlabel="Глубина x₁/L", ylabel="Сдвиг s")
    ax.grid(alpha=.23)
    ax.yaxis.set_major_locator(MaxNLocator(5))
fig.align_ylabels(axes)
target = app / "public/studies/difficult-case.svg"
fig.savefig(target, metadata={"Date": None, "Title": "Два импульса в материале 2",
                             "Description": "Профили сдвига около двух прежних остановок и сравнение с методом конечных объёмов."})
svg = re.sub(r'width="[\d.]+pt" height="[\d.]+pt"', 'width="100%" height="auto"', target.read_text(), count=1)
target.write_text("\n".join(line.rstrip() for line in svg.splitlines()) + "\n")
