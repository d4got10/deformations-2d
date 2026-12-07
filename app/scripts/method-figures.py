"""Rebuild the 69-run CSV and the published figure from the stage 17 studies."""
import csv
import gzip
import json
import re
from pathlib import Path

import matplotlib as mpl
import matplotlib.pyplot as plt

app = Path(__file__).resolve().parents[1]
results = app.parent / "docs/semianalytic-stages/results"
public = app / "public/studies"
cases = []
for key in ("hooke", "uniaxial-2022-Ia", "two-pulses"):
    with gzip.open(results / f"method-study-{key}.json.gz", "rt") as f:
        cases.append(json.load(f))

rows = []
for case in cases:
    assert len(case["rows"]) == 23
    for r in case["rows"]:
        actual = r["fronts"]
        exact = case.get("referenceEdges")
        matched = None
        if exact and actual is not None:
            assert r["complete"] and len(actual) == len(exact)
            matched = max(abs(a-b) for a, b in zip(actual, exact))
            assert matched < 1e-7
        if not r["complete"]:
            assert r["means"] is None and r["l1"] is None and r["xHalf"] is None
        checks = r.get("checks") or {}
        rows.append(dict(case=case["id"], method=r["method"], cellsPerL=r["cells"], cfl=r["cfl"],
                         fanStep=r["fanStep"], target=case["problem"]["tEnd"], end=r["end"],
                         complete=int(r["complete"]), reference=case["referenceType"],
                         **dict(zip(["L1_p","L1_s","L1_v1","L1_v3"], r["l1"] or [None]*4)),
                         halfLevel=case["threshold"], xHalf=r["xHalf"], xHalfRef=case["refX"],
                         xError=r["xError"], fittedCount=len(actual) if actual is not None else None,
                         maxMatchedFrontError=matched, energyResidual=r["relativeEnergyResidual"],
                         kinP=r["kin"][0], kinS=r["kin"][1], rhMax=checks.get("maxRHResidual"),
                         sonicMax=checks.get("maxSonicResidual"), minDmargin=checks.get("minDissipationMargin"),
                         warnings=len(r["flags"]), coarsened=int(r.get("coarsened", False)),
                         linearPasses=r.get("linearPasses"), untracked=r.get("untracked")))
    fv = [r for r in case["rows"] if r["method"] == "fv" and r["cfl"] == .4]
    assert all(x["l1"][0] > y["l1"][0] for x,y in zip(fv,fv[1:]))
with (public / "method-comparison.csv").open("w", newline="") as f:
    writer = csv.DictWriter(f,fieldnames=rows[0],lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)

mpl.rcParams.update({"svg.hashsalt":"stage-17", "svg.fonttype":"none", "font.size":10})
fig, (ax,bx) = plt.subplots(2,1,figsize=(7.2,7.8),layout="constrained")
fig.suptitle("Проверка пространственного уточнения",fontsize=16,weight="bold")
for case,label,marker in zip(cases[:2],["Закон Гука, косой импульс","Одноосный опыт I(a)"],["o","s"]):
    fv=[r for r in case["rows"] if r["method"]=="fv" and r["cfl"]==.4]
    scale=.01*sum(abs(w[0]) for w in case["reference"])
    ax.loglog([r["cells"] for r in fv],[r["l1"][0]/scale for r in fv],
              marker=marker,label=label)
ax.set_title("Конечные объёмы и два точных профиля",loc="left")
ax.set_ylabel("Относительная ошибка p")
ax.set_xlabel("Ячеек на единицу длины")
ax.set_xticks([100,200,400],["100","200","400"])
ax.xaxis.set_minor_formatter(mpl.ticker.NullFormatter())
ax.yaxis.set_major_formatter(mpl.ticker.FuncFormatter(lambda y,_: f"{y:g}"))
ax.yaxis.set_minor_formatter(mpl.ticker.NullFormatter())
ax.legend()

case=cases[-1]
for method,label,marker,col in [("fv","Конечные объёмы","o","#23649a"),("hybrid","Гибрид","s","#337554"),
                                ("semianalytic","Полуаналитический","D","#9e492a")]:
    rr=[r for r in case["rows"] if r["method"]==method and r["cfl"]==.4 and r["complete"]]
    bx.plot([r["cells"] for r in rr],[r["l1"][0]*1e5 for r in rr],marker=marker,label=label,color=col)
bx.axhline(case["referenceDifference"][0]*1e5,linestyle=":",color="#555",
           label="Расхождение МКО 800 и 1600")
bx.set_title("Два импульса в материале 2 при t = 0,5",loc="left")
bx.set(xlabel="Ячеек на единицу длины при CFL = 0,4",ylabel="Ошибка p, ×10⁻⁵",xticks=[100,200,400])
bx.legend()
for a in [ax,bx]:
    a.grid(alpha=.23)
target=public/"method-comparison.svg"
fig.savefig(target,metadata={"Date":None,"Title":"Ошибки профилей при уточнении сетки",
                             "Description":"Сравнение на общих интервалах 0,01. В нижней панели показаны только завершённые сеточные расчёты."})
svg=re.sub(r'width="[\d.]+pt" height="[\d.]+pt"', 'width="100%" height="auto"',target.read_text(),count=1)
target.write_text("\n".join(line.rstrip() for line in svg.splitlines())+"\n")
