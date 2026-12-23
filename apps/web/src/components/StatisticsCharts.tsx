import { useEffect, useMemo, useRef } from "react";
import type { EChartsOption } from "echarts";
import { init, use } from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { AxisPointerComponent, GridComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import { describeLabel } from "@perfect-draw/engine";
import type { CategoryStats, StatsReport } from "@perfect-draw/shared";
import { betShare } from "./ui/BetShare";

use([BarChart, LineChart, GridComponent, TooltipComponent, AxisPointerComponent, SVGRenderer]);

type TrendMetric = "accuracyPct" | "evLostPer1000" | "asDrilledReturnPct";

/** Chart colors come from the design tokens in tokens.css, so charts follow the app's palette. */
function chartTokens() {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    accuracy: token("--chart-accuracy", "#2d7058"), loss: token("--chart-loss", "#c8792b"), ret: token("--chart-return", "#3c5684"),
    bar: token("--chart-bar", "#2d7058"), axis: token("--chart-axis", "#6e7a72"), axisLine: token("--chart-axis-line", "#cbd3c8"),
    grid: token("--chart-grid", "#e4e8df"), ink: token("--chart-ink", "#364437"),
    font: token("--font-ui", "system-ui, sans-serif"),
  };
}

/** Axis ticks: chosen by the chart, so shown as they are, without the noise of 0.1 + 0.2. */
const TICK = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });
const tick = (value: number) => `${TICK.format(value)}%`;

function labelFor(label: string, familyId: string) {
  try { return describeLabel(label, familyId as Parameters<typeof describeLabel>[1]); }
  catch { return label; }
}

const FULL_DAY = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
function fullDay(value: number) {
  return FULL_DAY.format(value);
}

export function TrendChart({ report, metric }: { report: StatsReport; metric: TrendMetric }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<ReturnType<typeof init> | null>(null);
  const rows = report.trend;
  const meta = metric === "accuracyPct"
    ? { label: "Daily accuracy", unit: "%", color: chartTokens().accuracy, format: (value: number) => `${value.toFixed(2)}%` }
    : metric === "evLostPer1000"
      ? { label: "Cost of mistakes", unit: "% of bet", color: chartTokens().loss, format: (value: number) => betShare(value, 100, { digits: 3 }) }
      : { label: "As-drilled return", unit: "%", color: chartTokens().ret, format: (value: number) => `${value.toFixed(3)}%` };

  useEffect(() => {
    const node = host.current;
    if (!node || !rows.length) return;
    chart.current?.dispose();
    const instance = init(node, undefined, { renderer: "svg" });
    chart.current = instance;
    const option: EChartsOption = {
      animationDuration: 280,
      grid: { left: 68, right: 22, top: 18, bottom: 42 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "line" },
        formatter: (input: unknown) => {
          const first = Array.isArray(input) ? input[0] as { value?: unknown } : input as { value?: unknown } | null;
          if (!first || !Array.isArray(first.value) || first.value.length < 2) return "";
          const at = Number(first.value[0]);
          const value = Number(first.value[1]);
          if (!Number.isFinite(at) || !Number.isFinite(value)) return "";
          return `${fullDay(at)}<br />${meta.label}: ${meta.format(value)}`;
        },
      },
      xAxis: {
        type: "time",
        axisLabel: { color: chartTokens().axis, hideOverlap: true, formatter: "{MMM} {d}, {yyyy}" },
        axisLine: { lineStyle: { color: chartTokens().axisLine } },
      },
      yAxis: {
        type: "value",
        scale: true,
        name: meta.unit,
        nameTextStyle: { color: chartTokens().axis, fontSize: 10 },
        axisLabel: {
          color: chartTokens().axis,
          formatter: tick,
        },
        splitLine: { lineStyle: { color: chartTokens().grid } },
      },
      series: [{
        name: meta.label,
        type: "line",
        showSymbol: rows.length < 10,
        symbolSize: 7,
        connectNulls: false,
        // The report's cost is in credits per 1,000 hands; charted as a share of what was bet on them.
        data: rows.map(row => [row.at, metric === "evLostPer1000" ? row.evLostPer1000 / (10 * report.coins) : row[metric]]),
        lineStyle: { width: 2.5, color: meta.color },
        itemStyle: { color: meta.color },
      }],
    };
    instance.setOption(option);
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(node);
    return () => {
      observer.disconnect();
      instance.dispose();
      if (chart.current === instance) chart.current = null;
    };
  }, [rows, report.coins, metric, meta.label, meta.unit, meta.color]);

  return <div ref={host} className="stats-chart" role="img" aria-label={`${meta.label} by local day. The accessible data table below contains every recorded day.`} />;
}

export function WeaknessRankingChart({ categories, coins, familyId }: { categories: CategoryStats[]; /** The bet, per line: weakness is a share of it. */ coins: number; familyId: StatsReport["familyId"] }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<ReturnType<typeof init> | null>(null);
  const total = categories.filter(category => category.n > 0 && category.weakness > 0).length;
  const ranked = useMemo(() => categories.filter(category => category.n > 0 && category.weakness > 0).slice(0, 10), [categories]);
  const chartHeight = Math.max(164, ranked.length * 40 + 22);
  const names = useMemo(() => ranked.map(category => labelFor(category.label, familyId)), [ranked, familyId]);

  useEffect(() => {
    const node = host.current;
    if (!node || !ranked.length) return;
    chart.current?.dispose();
    const instance = init(node, undefined, { renderer: "svg" });
    chart.current = instance;
    const option: EChartsOption = {
      animationDuration: 260,
      grid: { left: 168, right: 56, top: 12, bottom: 26 },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (input: unknown) => {
          const first = Array.isArray(input) ? input[0] as { dataIndex?: number } : input as { dataIndex?: number } | null;
          const row = first && typeof first.dataIndex === "number" ? ranked[first.dataIndex] : undefined;
          if (!row) return "";
          return `${labelFor(row.label, familyId)}<br />Engine weakness: ${betShare(row.weakness, coins, { digits: "fine", long: true })} per real hand<br />Observed decisions: ${row.n}`;
        },
      },
      xAxis: {
        type: "value",
        min: 0,
        name: "% of bet / real hand",
        nameLocation: "middle",
        nameGap: 23,
        nameTextStyle: { color: chartTokens().axis, fontSize: 9 },
        axisLabel: { color: chartTokens().axis, formatter: tick, hideOverlap: true },
        axisLine: { lineStyle: { color: chartTokens().axisLine } },
        splitLine: { lineStyle: { color: chartTokens().grid } },
      },
      yAxis: {
        type: "category",
        data: names,
        inverse: true,
        axisLabel: { color: chartTokens().ink, width: 148, overflow: "truncate", fontSize: 10 },
        axisLine: { lineStyle: { color: chartTokens().axisLine } },
      },
      series: [{
        name: "Engine weakness",
        type: "bar",
        data: ranked.map(category => category.weakness / coins * 100),
        barMaxWidth: 22,
        itemStyle: { color: chartTokens().bar, borderRadius: [0, 3, 3, 0] },
        label: {
          show: true,
          position: "right",
          color: chartTokens().ink,
          fontSize: 9,
          formatter: (input: unknown) => {
            const value = input && typeof input === "object" && "value" in input ? Number(input.value) : NaN;
            return Number.isFinite(value) ? betShare(value, 100, { digits: "fine" }) : "";
          },
        },
      }],
    };
    instance.setOption(option);
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(node);
    return () => {
      observer.disconnect();
      instance.dispose();
      if (chart.current === instance) chart.current = null;
    };
  }, [ranked, names, coins, familyId]);

  return <div className="stats-weakness-chart-block">
    {ranked.length ? <>
      <p className="stats-chart-disclosure">Showing top {ranked.length} of {total} positive observed categories. Values are the engine's weakness, as a percentage of your bet per real hand.</p>
      <div ref={host} className="stats-weakness-chart" style={{ height: chartHeight }} role="img" aria-label={`Horizontal bars, top ${ranked.length} of ${total} positive observed categories, ranked by engine-supplied weakness as a percentage of your bet per real hand. The table below is an accessible data alternative.`} />
      <details className="stats-data-details"><summary>View weakness chart data table ({ranked.length} shown)</summary><div className="table-scroll"><table className="stats-table"><caption>Top {ranked.length} of {total} positive observed categories · engine-supplied weakness</caption><thead><tr><th scope="col">Optimal category</th><th scope="col">Decisions</th><th scope="col">Weakness (% of bet / real hand)</th></tr></thead><tbody>{ranked.map(category => <tr key={category.label}><th scope="row">{labelFor(category.label, familyId)}</th><td>{category.n}</td><td>{betShare(category.weakness, coins, { digits: "fine" })}</td></tr>)}</tbody></table></div></details>
    </> : <div className="stats-chart-empty">No positive observed weakness scores in this scope. Unsampled categories have unknown costs and are not plotted.</div>}
  </div>;
}
