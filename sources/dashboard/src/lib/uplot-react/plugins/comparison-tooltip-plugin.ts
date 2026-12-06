import type uPlot from "uplot";

const NEAREST_VALUE_RADIUS = 12;

function nearestFiniteAt(series: (number | null)[], idx: number): number | null {
  const at = series[idx];
  if (at != null && Number.isFinite(at)) return at;

  for (let d = 1; d <= NEAREST_VALUE_RADIUS; d++) {
    const li = idx - d;
    const ri = idx + d;
    if (li >= 0) {
      const v = series[li];
      if (v != null && Number.isFinite(v)) return v;
    }
    if (ri < series.length) {
      const v = series[ri];
      if (v != null && Number.isFinite(v)) return v;
    }
  }
  return null;
}

export function comparisonTooltipPlugin(
  formatX: (x: number) => string,
  formatValue: (value: number) => string,
  seriesLabels: string[],
  seriesColors: string[],
): uPlot.Plugin {
  let tooltip: HTMLDivElement | null = null;
  let overLeft = 0;
  let overTop = 0;

  function hideTooltip() {
    if (tooltip) tooltip.style.display = "none";
  }

  function setTooltip(u: uPlot, idx: number) {
    if (!tooltip || idx == null) return;

    const xVal = u.data[0][idx] as number;
    const rows: string[] = [
      `<div style="color:var(--muted-foreground);margin-bottom:4px">${formatX(xVal)}</div>`,
    ];

    for (let si = 1; si < u.series.length; si++) {
      const seriesData = u.data[si] as (number | null)[] | undefined;
      const val = seriesData ? nearestFiniteAt(seriesData, idx) : null;
      const label = seriesLabels[si - 1] ?? u.series[si].label ?? `Series ${si}`;
      const color = seriesColors[si - 1] ?? u.series[si].stroke ?? "var(--foreground)";
      const formatted = val == null || !Number.isFinite(val) ? "—" : formatValue(val);
      rows.push(
        `<div style="display:flex;align-items:center;gap:6px;line-height:1.5">` +
          `<span style="width:8px;height:8px;border-radius:50%;background:${color};flex-shrink:0"></span>` +
          `<span style="color:var(--muted-foreground)">${label}</span>` +
          `<span style="margin-left:auto;font-weight:500">${formatted}</span>` +
          `</div>`,
      );
    }

    tooltip.innerHTML = rows.join("");
    tooltip.style.display = "block";

    const left = u.valToPos(xVal, "x");
    const top = u.cursor.top ?? u.bbox.top / 2;
    const x = overLeft + left;
    const y = overTop + top;
    const { offsetWidth: tw, offsetHeight: th } = tooltip;

    let tooltipLeft = x + 10;
    if (tooltipLeft + tw > u.width) tooltipLeft = x - 10 - tw;

    let tooltipTop = y + 10;
    if (tooltipTop + th > u.height) tooltipTop = y - 10 - th;

    tooltip.style.left = `${tooltipLeft}px`;
    tooltip.style.top = `${tooltipTop}px`;
  }

  return {
    hooks: {
      ready: [
        (u) => {
          tooltip = document.createElement("div");
          Object.assign(tooltip.style, {
            position: "absolute",
            display: "none",
            pointerEvents: "none",
            zIndex: "10",
            padding: "6px 10px",
            borderRadius: "6px",
            fontSize: "12px",
            lineHeight: "1.4",
            border: "1px solid var(--border)",
            background: "var(--popover)",
            color: "var(--popover-foreground)",
            boxShadow: "0 1px 2px rgb(0 0 0 / 0.05)",
            fontVariantNumeric: "tabular-nums",
            minWidth: "140px",
          });
          overLeft = Number.parseFloat(u.over.style.left);
          overTop = Number.parseFloat(u.over.style.top);
          u.root.querySelector(".u-wrap")!.appendChild(tooltip);
        },
      ],
      setCursor: [
        (u) => {
          const idx = u.cursor.idx;
          if (idx == null) hideTooltip();
          else setTooltip(u, idx);
        },
      ],
      destroy: [() => hideTooltip()],
    },
  };
}
