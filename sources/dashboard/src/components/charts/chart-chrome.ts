import { useEffect, useState } from "react";

function readChartChromeColors() {
  const el = document.createElement("span");
  el.style.display = "none";
  document.documentElement.appendChild(el);

  el.style.color = "var(--muted-foreground)";
  const axis = getComputedStyle(el).color;

  el.style.color = "var(--border)";
  const grid = getComputedStyle(el).color;

  el.remove();
  return { axis, grid };
}

export function useChartChromeColors() {
  const [colors, setColors] = useState(readChartChromeColors);

  useEffect(() => {
    const update = () => setColors(readChartChromeColors());

    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", update);

    return () => {
      observer.disconnect();
      media.removeEventListener("change", update);
    };
  }, []);

  return colors;
}
