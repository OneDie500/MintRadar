
"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import type {
  PriceHistoryResult,
  PriceHistoryPoint,
  PriceHistoryStatistics,
} from "../../lib/tcgapi-price-history";

import type {
  CompSelection,
} from "../../lib/tcgapi-sold-comps";

type Props = {
  providerId: string;
  printing: string;
  cardName?: string;
  selection?: CompSelection;
  marketPrice?: number | null;
  ebayMedian30d?: number | null;
  currency?: string | null;
};

type HistoryResponse = {
  ok: boolean;
  code?: string;
  error?: string;
  history?: PriceHistoryResult | null;
  evaluationOnly?: boolean;
};

type SeriesKey =
  | "marketPrice"
  | "ebayMedian30d";

const RAW_SELECTION: CompSelection = {
  listingType: "raw",
};

const WIDTH = 760;
const HEIGHT = 300;

const LEFT = 18;
const RIGHT = 92;
const TOP = 20;
const BOTTOM = 38;

const PLOT_WIDTH =
  WIDTH - LEFT - RIGHT;

const PLOT_HEIGHT =
  HEIGHT - TOP - BOTTOM;

const MARKET_COLOR = "#34d399";
const EBAY_COLOR = "#60a5fa";
const REFERENCE_COLOR = "#fbbf24";

function normalize(value: string) {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function validPrice(
  value: unknown
): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0
  );
}

function formatPrice(
  value: number | null | undefined,
  currency?: string | null
): string {
  if (!validPrice(value)) {
    return "Unavailable";
  }

  if (currency) {
    try {
      return new Intl.NumberFormat(
        "en-US",
        {
          style: "currency",
          currency,
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }
      ).format(value);
    } catch {
      // Fall back to numeric formatting.
    }
  }

  return value.toLocaleString(
    "en-US",
    {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }
  );
}

function formatDate(
  value: string
): string {
  const date = new Date(
    `${value.slice(0, 10)}T00:00:00Z`
  );

  if (
    Number.isNaN(date.getTime())
  ) {
    return "Unknown date";
  }

  return date.toLocaleDateString(
    "en-US",
    {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }
  );
}

function formatChange(
  value: number | null
): string {
  if (
    value === null ||
    !Number.isFinite(value)
  ) {
    return "Unavailable";
  }

  return (
    (value > 0 ? "+" : "") +
    value.toFixed(2) +
    "%"
  );
}

function changeColor(
  value: number | null
): string {
  if (value === null || value === 0) {
    return "text-zinc-400";
  }

  return value > 0
    ? "text-emerald-400"
    : "text-red-400";
}

function getSeriesValue(
  point: PriceHistoryPoint,
  field: SeriesKey
): number | null {
  // Partial or unknown eBay coverage
  // is not plotted as a complete
  // rolling 30-day median.

  if (
    field === "ebayMedian30d" &&
    point.ebayCoverageDays !== 30
  ) {
    return null;
  }

  const value = point[field];

  return validPrice(value)
    ? value
    : null;
}

function xPosition(
  index: number,
  total: number
): number {
  if (total <= 1) {
    return LEFT + PLOT_WIDTH / 2;
  }

  return (
    LEFT +
    (index / (total - 1)) *
      PLOT_WIDTH
  );
}

function makePath(
  points: PriceHistoryPoint[],
  field: SeriesKey,
  yPosition: (price: number) => number
): string {
  let path = "";
  let previousAvailable = false;

  points.forEach((point, index) => {
    const value = getSeriesValue(
      point,
      field
    );

    if (value === null) {
      previousAvailable = false;
      return;
    }

    const x = xPosition(
      index,
      points.length
    );

    const y = yPosition(value);

    path +=
      `${previousAvailable ? "L" : "M"}` +
      `${x.toFixed(2)} ` +
      `${y.toFixed(2)} `;

    previousAvailable = true;
  });

  return path.trim();
}

function StatisticsCard({
  title,
  statistics,
  currency,
  color,
}: {
  title: string;
  statistics: PriceHistoryStatistics;
  currency: string | null;
  color: string;
}) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-black p-3">
      <div className="flex items-center gap-2">
        <span
          className="h-2 w-2 rounded-full"
          style={{
            backgroundColor: color,
          }}
        />

        <p className="text-xs font-bold text-zinc-300">
          {title}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 mt-4">
        <div>
          <p className="text-[10px] text-zinc-500 uppercase">
            Observed low
          </p>

          <p className="font-bold text-white tabular-nums">
            {formatPrice(
              statistics.low,
              currency
            )}
          </p>
        </div>

        <div>
          <p className="text-[10px] text-zinc-500 uppercase">
            Observed high
          </p>

          <p className="font-bold text-white tabular-nums">
            {formatPrice(
              statistics.high,
              currency
            )}
          </p>
        </div>

        <div>
          <p className="text-[10px] text-zinc-500 uppercase">
            Observed change
          </p>

          <p
            className={[
              "font-bold tabular-nums",
              changeColor(
                statistics.changePercent
              ),
            ].join(" ")}
          >
            {formatChange(
              statistics.changePercent
            )}
          </p>
        </div>

        <div>
          <p className="text-[10px] text-zinc-500 uppercase">
            Coverage
          </p>

          <p className="font-bold text-white">
            {statistics.observedDays}/30 days
          </p>
        </div>
      </div>

      {statistics.firstDate &&
        statistics.latestDate && (
          <p className="text-[10px] text-zinc-500 mt-3">
            {formatDate(
              statistics.firstDate
            )}
            {" – "}
            {formatDate(
              statistics.latestDate
            )}
          </p>
        )}

      {!statistics.completeWindow && (
        <p className="text-[10px] text-zinc-500 mt-2">
          Incomplete history. Statistics
          reflect available observations.
        </p>
      )}
    </div>
  );
}

function HistoryChart({
  history,
  marketPrice,
  ebayMedian30d,
  referenceCurrency,
}: {
  history: PriceHistoryResult;
  marketPrice?: number | null;
  ebayMedian30d?: number | null;
  referenceCurrency?: string | null;
}) {
  const chartId = useId();

  const points = history.points;

  const isRaw =
    history.selection.listingType ===
    "raw";

  const [showMarket, setShowMarket] =
    useState(isRaw);

  const [showEbay, setShowEbay] =
    useState(true);

  const [
    showMarketReference,
    setShowMarketReference,
  ] = useState(false);

  const [
    showEbayReference,
    setShowEbayReference,
  ] = useState(false);

  const [
    selectedIndex,
    setSelectedIndex,
  ] = useState(
    Math.max(0, points.length - 1)
  );

  const activeIndex = Math.min(
    Math.max(selectedIndex, 0),
    points.length - 1
  );

  const activePoint =
    points[activeIndex];

  const currency =
    history.currency;

  // Do not combine reference prices
  // with history of unknown or
  // different currencies.

  const referenceCompatible =
    Boolean(currency) &&
    Boolean(referenceCurrency) &&
    currency?.toUpperCase() ===
      referenceCurrency?.toUpperCase();

  const canShowMarketReference =
    isRaw &&
    referenceCompatible &&
    validPrice(marketPrice);

  const canShowEbayReference =
    referenceCompatible &&
    validPrice(ebayMedian30d);

  const visibleMarket =
    isRaw && showMarket;

  const visibleEbay =
    showEbay;

  const bounds = useMemo(() => {
    const values: number[] = [];

    for (const point of points) {
      if (visibleMarket) {
        const value = getSeriesValue(
          point,
          "marketPrice"
        );

        if (value !== null) {
          values.push(value);
        }
      }

      if (visibleEbay) {
        const value = getSeriesValue(
          point,
          "ebayMedian30d"
        );

        if (value !== null) {
          values.push(value);
        }
      }
    }

    if (
      showMarketReference &&
      canShowMarketReference &&
      validPrice(marketPrice)
    ) {
      values.push(marketPrice);
    }

    if (
      showEbayReference &&
      canShowEbayReference &&
      validPrice(ebayMedian30d)
    ) {
      values.push(ebayMedian30d);
    }

    if (!values.length) {
      return {
        minimum: 0,
        maximum: 1,
      };
    }

    const low = Math.min(...values);
    const high = Math.max(...values);

    const padding = Math.max(
      (high - low) * 0.15,
      high * 0.025,
      0.01
    );

    return {
      minimum: Math.max(
        0,
        low - padding
      ),

      maximum: high + padding,
    };
  }, [
    points,
    visibleMarket,
    visibleEbay,
    showMarketReference,
    showEbayReference,
    canShowMarketReference,
    canShowEbayReference,
    marketPrice,
    ebayMedian30d,
  ]);

  function yPosition(
    price: number
  ): number {
    const range =
      bounds.maximum -
      bounds.minimum;

    return (
      TOP +
      PLOT_HEIGHT -
      (
        (price - bounds.minimum) /
        range
      ) *
        PLOT_HEIGHT
    );
  }

  const marketPath = makePath(
    points,
    "marketPrice",
    yPosition
  );

  const ebayPath = makePath(
    points,
    "ebayMedian30d",
    yPosition
  );

  const activeMarket = activePoint
    ? getSeriesValue(
        activePoint,
        "marketPrice"
      )
    : null;

  const activeEbay = activePoint
    ? getSeriesValue(
        activePoint,
        "ebayMedian30d"
      )
    : null;

  const ticks = Array.from(
    { length: 5 },
    (_, index) =>
      bounds.minimum +
      (
        (bounds.maximum -
          bounds.minimum) *
        index
      ) /
        4
  );

  const dateIndexes = Array.from(
    new Set([
      0,
      Math.round(
        (points.length - 1) * 0.25
      ),
      Math.round(
        (points.length - 1) * 0.5
      ),
      Math.round(
        (points.length - 1) * 0.75
      ),
      points.length - 1,
    ])
  ).filter(
    (index) => index >= 0
  );

  const hasMarket =
    history.statistics.market
      .observedDays > 0;

  const hasEbay =
    history.statistics.ebay
      .observedDays > 0;

  const hasPartialCoverage =
    points.some(
      (point) => point.partialCoverage
    );

  function selectPointer(
    event: React.PointerEvent<SVGSVGElement>
  ) {
    const rectangle =
      event.currentTarget
        .getBoundingClientRect();

    if (rectangle.width <= 0) {
      return;
    }

    const localX =
      (
        (event.clientX -
          rectangle.left) /
        rectangle.width
      ) * WIDTH;

    const ratio = Math.min(
      1,
      Math.max(
        0,
        (localX - LEFT) /
          PLOT_WIDTH
      )
    );

    setSelectedIndex(
      Math.round(
        ratio * (points.length - 1)
      )
    );
  }

  if (
    !hasMarket &&
    !hasEbay
  ) {
    return (
      <div className="rounded-xl border border-zinc-800 bg-black p-5">
        <p className="font-bold text-zinc-300">
          Historical pricing unavailable
        </p>

        <p className="text-xs text-zinc-500 mt-2">
          No eligible historical prices
          were returned for this exact
          card and printing.
        </p>

        {hasPartialCoverage && (
          <p className="text-xs text-amber-400 mt-3">
            Partial eBay observations
            were returned but are not
            treated as complete 30-day
            medians.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-zinc-800 bg-black p-3 sm:p-4">
        <div className="flex flex-wrap justify-between items-start gap-3">
          <div>
            <p className="text-xs text-zinc-500 uppercase tracking-wide">
              Selected date
            </p>

            <p className="text-lg font-black text-white mt-1">
              {activePoint
                ? formatDate(
                    activePoint.date
                  )
                : "Unavailable"}
            </p>
          </div>

          <div className="text-right">
            <p className="text-[10px] text-zinc-500">
              {formatDate(
                history.windowStart
              )}
              {" – "}
              {formatDate(
                history.windowEnd
              )}
            </p>

            <p className="text-[10px] text-zinc-500 mt-1">
              {currency ||
                "Currency unverified"}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 mt-4">
          {isRaw && (
            <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-3">
              <p className="text-[10px] text-zinc-500 uppercase">
                TCGplayer Market
              </p>

              <p className="text-xl font-black text-emerald-400 tabular-nums mt-1">
                {formatPrice(
                  activeMarket,
                  currency
                )}
              </p>
            </div>
          )}

          <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-3">
            <p className="text-[10px] text-zinc-500 uppercase">
              eBay 30-Day Median
            </p>

            <p className="text-xl font-black text-blue-400 tabular-nums mt-1">
              {formatPrice(
                activeEbay,
                currency
              )}
            </p>

            {activePoint?.ebaySales30d !=
              null && (
                <p className="text-[10px] text-zinc-500 mt-1">
                  {activePoint.ebaySales30d}
                  {" reported sales"}
                </p>
              )}
          </div>
        </div>

        {activePoint?.partialCoverage && (
          <p className="text-[10px] text-amber-400 mt-3">
            Partial or unverified eBay
            coverage on this date.
          </p>
        )}

        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="w-full h-auto mt-4 select-none"
          style={{
            touchAction: "pan-y",
          }}
          role="img"
          aria-labelledby={`${chartId}-title`}
          onPointerDown={selectPointer}
          onPointerMove={selectPointer}
        >
          <title id={`${chartId}-title`}>
            Interactive historical
            market prices and rolling
            eBay sold medians
          </title>

          {ticks.map((tick, index) => (
            <g key={index}>
              <line
                x1={LEFT}
                x2={LEFT + PLOT_WIDTH}
                y1={yPosition(tick)}
                y2={yPosition(tick)}
                stroke="#27272a"
                strokeDasharray="4 5"
              />

              <text
                x={LEFT + PLOT_WIDTH + 9}
                y={yPosition(tick) + 4}
                fill="#a1a1aa"
                fontSize="12"
              >
                {formatPrice(
                  tick,
                  currency
                )}
              </text>
            </g>
          ))}

          {showMarketReference &&
            canShowMarketReference &&
            validPrice(marketPrice) && (
              <line
                x1={LEFT}
                x2={LEFT + PLOT_WIDTH}
                y1={yPosition(marketPrice)}
                y2={yPosition(marketPrice)}
                stroke={REFERENCE_COLOR}
                strokeWidth="1.5"
                strokeDasharray="7 5"
              />
            )}

          {showEbayReference &&
            canShowEbayReference &&
            validPrice(ebayMedian30d) && (
              <line
                x1={LEFT}
                x2={LEFT + PLOT_WIDTH}
                y1={yPosition(ebayMedian30d)}
                y2={yPosition(ebayMedian30d)}
                stroke="#c084fc"
                strokeWidth="1.5"
                strokeDasharray="7 5"
              />
            )}

          {visibleMarket && (
            <path
              d={marketPath}
              fill="none"
              stroke={MARKET_COLOR}
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {visibleEbay && (
            <path
              d={ebayPath}
              fill="none"
              stroke={EBAY_COLOR}
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {points.map((point, index) => {
            const market =
              getSeriesValue(
                point,
                "marketPrice"
              );

            const ebay =
              getSeriesValue(
                point,
                "ebayMedian30d"
              );

            const x = xPosition(
              index,
              points.length
            );

            return (
              <g key={point.date}>
                {visibleMarket &&
                  market !== null && (
                    <circle
                      cx={x}
                      cy={yPosition(market)}
                      r="2.5"
                      fill={MARKET_COLOR}
                    />
                  )}

                {visibleEbay &&
                  ebay !== null && (
                    <circle
                      cx={x}
                      cy={yPosition(ebay)}
                      r="2.5"
                      fill={EBAY_COLOR}
                    />
                  )}
              </g>
            );
          })}

          <line
            x1={xPosition(
              activeIndex,
              points.length
            )}
            x2={xPosition(
              activeIndex,
              points.length
            )}
            y1={TOP}
            y2={TOP + PLOT_HEIGHT}
            stroke="#a1a1aa"
            strokeDasharray="4 4"
          />

          {visibleMarket &&
            activeMarket !== null && (
              <circle
                cx={xPosition(
                  activeIndex,
                  points.length
                )}
                cy={yPosition(activeMarket)}
                r="5"
                fill={MARKET_COLOR}
                stroke="white"
                strokeWidth="1.5"
              />
            )}

          {visibleEbay &&
            activeEbay !== null && (
              <circle
                cx={xPosition(
                  activeIndex,
                  points.length
                )}
                cy={yPosition(activeEbay)}
                r="5"
                fill={EBAY_COLOR}
                stroke="white"
                strokeWidth="1.5"
              />
            )}

          {dateIndexes.map(
            (index, position) => (
              <text
                key={index}
                x={xPosition(
                  index,
                  points.length
                )}
                y={HEIGHT - 10}
                fill="#a1a1aa"
                fontSize="12"
                textAnchor={
                  position === 0
                    ? "start"
                    : position ===
                        dateIndexes.length - 1
                      ? "end"
                      : "middle"
                }
              >
                {formatDate(
                  points[index].date
                )}
              </text>
            )
          )}
        </svg>

        <input
          type="range"
          aria-label="Explore historical pricing dates"
          min={0}
          max={Math.max(
            0,
            points.length - 1
          )}
          step={1}
          value={activeIndex}
          onChange={(event) =>
            setSelectedIndex(
              Number(event.target.value)
            )
          }
          className="w-full accent-emerald-400 cursor-pointer mt-2"
        />

        <p className="text-[10px] text-zinc-500 text-center mt-2">
          Hover, touch or use the slider
          to explore historical prices.
        </p>

        <div className="flex flex-wrap gap-x-5 gap-y-3 mt-5">
          {isRaw && hasMarket && (
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={showMarket}
                onChange={(event) =>
                  setShowMarket(
                    event.target.checked
                  )
                }
                className="accent-emerald-400"
              />

              <span
                style={{
                  color: MARKET_COLOR,
                }}
              >
                Market history
              </span>
            </label>
          )}

          {hasEbay && (
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={showEbay}
                onChange={(event) =>
                  setShowEbay(
                    event.target.checked
                  )
                }
                className="accent-blue-400"
              />

              <span
                style={{
                  color: EBAY_COLOR,
                }}
              >
                eBay median history
              </span>
            </label>
          )}

          {canShowMarketReference && (
            <label className="flex items-center gap-2 text-xs text-amber-400 cursor-pointer">
              <input
                type="checkbox"
                checked={showMarketReference}
                onChange={(event) =>
                  setShowMarketReference(
                    event.target.checked
                  )
                }
                className="accent-amber-400"
              />

              Current market reference
            </label>
          )}

          {canShowEbayReference && (
            <label className="flex items-center gap-2 text-xs text-purple-400 cursor-pointer">
              <input
                type="checkbox"
                checked={showEbayReference}
                onChange={(event) =>
                  setShowEbayReference(
                    event.target.checked
                  )
                }
                className="accent-purple-400"
              />

              Current median reference
            </label>
          )}
        </div>

        {!referenceCompatible && (
          <p className="text-[10px] text-zinc-500 mt-3">
            Reference lines require
            matching, confirmed currencies.
          </p>
        )}

        {hasPartialCoverage && (
          <p className="text-[10px] text-zinc-500 mt-3">
            Partial eBay observations
            are excluded from the
            complete-median chart.
          </p>
        )}
      </div>

      <div
        className={
          isRaw
            ? "grid grid-cols-1 sm:grid-cols-2 gap-3"
            : "grid grid-cols-1 gap-3"
        }
      >
        {isRaw && (
          <StatisticsCard
            title="Market price history"
            statistics={
              history.statistics.market
            }
            currency={currency}
            color={MARKET_COLOR}
          />
        )}

        <StatisticsCard
          title="eBay median history"
          statistics={
            history.statistics.ebay
          }
          currency={currency}
          color={EBAY_COLOR}
        />
      </div>

      <p className="text-[10px] text-zinc-500 leading-relaxed">
        Provider-reported historical
        pricing. eBay history represents
        rolling sold medians, not
        individual sale prices. Missing
        observations are preserved as
        gaps. No prices are interpolated.
      </p>
    </div>
  );
}

function HistoryPanel({
  providerId,
  printing,
  cardName,
  selection = RAW_SELECTION,
  marketPrice,
  ebayMedian30d,
  currency,
}: Props) {
  const [history, setHistory] =
    useState<PriceHistoryResult | null>(
      null
    );

  const [loading, setLoading] =
    useState(false);

  const [error, setError] =
    useState("");

  const requestRef =
    useRef<AbortController | null>(
      null
    );

  const listingType =
    selection.listingType;

  const grade =
    selection.listingType === "graded"
      ? selection.grade
      : "";

  useEffect(() => {
    return () => {
      requestRef.current?.abort();
    };
  }, []);

  async function loadHistory() {
    if (
      !/^[1-9]\d{0,15}$/.test(
        providerId
      ) ||
      !printing.trim()
    ) {
      setError(
        "An exact card ID and printing are required."
      );

      return;
    }

    if (
      listingType === "graded" &&
      !grade.trim()
    ) {
      setError(
        "Select an exact grading company and grade."
      );

      return;
    }

    requestRef.current?.abort();

    const controller =
      new AbortController();

    requestRef.current =
      controller;

    setLoading(true);
    setError("");
    setHistory(null);

    try {
      const params =
        new URLSearchParams({
          providerId,
          printing,
          listingType,
        });

      if (
        listingType === "graded"
      ) {
        params.set(
          "grade",
          grade
        );
      }

      const response = await fetch(
        `/api/pricing/history?${params.toString()}`,
        {
          cache: "no-store",
          signal: controller.signal,
        }
      );

      const payload =
        (await response.json()) as
          HistoryResponse;

      if (
        controller.signal.aborted
      ) {
        return;
      }

      if (
        !response.ok ||
        !payload.ok
      ) {
        throw new Error(
          payload.error ||
            "Historical pricing is unavailable."
        );
      }

      const result =
        payload.history;

      if (
        !result ||
        result.provider !== "tcgapi" ||
        result.providerId !==
          providerId ||
        typeof result.printing !==
          "string" ||
        normalize(result.printing) !==
          normalize(printing) ||
        result.selection?.listingType !==
          listingType ||
        result.range !== "month" ||
        result.windowDays !== 30 ||
        !Array.isArray(result.points) ||
        result.points.length !== 30 ||
        !result.statistics?.market ||
        !result.statistics?.ebay ||
        payload.evaluationOnly !== true
      ) {
        throw new Error(
          "Historical response does not match the selected card."
        );
      }

      if (
        listingType === "graded" &&
        (
          result.selection.listingType !==
            "graded" ||
          normalize(
            result.selection.grade
          ) !== normalize(grade)
        )
      ) {
        throw new Error(
          "Historical response does not match the selected grade."
        );
      }

      const dates = result.points.map(
        (point) => point.date
      );

      if (
        new Set(dates).size !== 30 ||
        dates.some(
          (date, index) =>
            typeof date !== "string" ||
            !/^\d{4}-\d{2}-\d{2}$/.test(
              date
            ) ||
            (
              index > 0 &&
              date <= dates[index - 1]
            )
        )
      ) {
        throw new Error(
          "Historical response contains invalid dates."
        );
      }

      setHistory(result);
    } catch (err) {
      if (
        controller.signal.aborted
      ) {
        return;
      }

      setError(
        err instanceof Error
          ? err.message
          : "Unable to load historical pricing."
      );
    } finally {
      if (
        !controller.signal.aborted &&
        requestRef.current ===
          controller
      ) {
        setLoading(false);
        requestRef.current = null;
      }
    }
  }

  return (
    <section className="rounded-2xl border border-zinc-800 bg-zinc-950 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[10px] text-emerald-400 uppercase tracking-widest font-bold">
            MintRadar Market Intelligence
          </p>

          <h3 className="text-lg font-black text-white mt-1">
            30-Day Price History
          </h3>

          {cardName && (
            <p className="text-xs text-zinc-400 mt-1">
              {cardName}
            </p>
          )}

          <p className="text-[10px] text-zinc-500 mt-1">
            {printing}
            {" · "}
            {listingType === "graded"
              ? grade
              : "Raw"}
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() =>
            void loadHistory()
          }
          className="rounded-lg border border-emerald-400/50 bg-emerald-400/10 px-4 py-2 text-xs font-bold text-emerald-400 hover:bg-emerald-400/20 disabled:opacity-40"
        >
          {loading
            ? "Loading..."
            : history
              ? "Refresh History"
              : "Load Price History"}
        </button>
      </div>

      {!history &&
        !loading &&
        !error && (
          <div className="rounded-xl border border-dashed border-zinc-800 bg-black p-6 mt-4 text-center">
            <p className="text-sm font-bold text-zinc-300">
              Explore historical prices
            </p>

            <p className="text-xs text-zinc-500 mt-2">
              Load the last 30 days of
              available pricing for this
              exact card and printing.
            </p>
          </div>
        )}

      {loading && (
        <div
          role="status"
          className="rounded-xl border border-zinc-800 bg-black p-6 mt-4"
        >
          <div className="animate-pulse space-y-3">
            <div className="h-4 w-1/3 rounded bg-zinc-800" />

            <div className="h-40 rounded bg-zinc-900" />

            <div className="h-3 w-2/3 rounded bg-zinc-800" />
          </div>

          <p className="text-xs text-zinc-500 mt-4">
            Retrieving historical pricing...
          </p>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-zinc-800 bg-black p-4 mt-4"
        >
          <p className="text-sm font-bold text-zinc-300">
            Price history unavailable
          </p>

          <p className="text-xs text-zinc-500 mt-2">
            {error}
          </p>
        </div>
      )}

      {history && !loading && (
        <div className="mt-5">
          <HistoryChart
            key={history.fetchedAt}
            history={history}
            marketPrice={marketPrice}
            ebayMedian30d={ebayMedian30d}
            referenceCurrency={currency}
          />

          <p className="text-[10px] text-zinc-500 mt-3">
            {history.fromCache
              ? "Cached provider response"
              : "Live provider response"}
            {" · "}
            {new Date(
              history.fetchedAt
            ).toLocaleString()}
          </p>
        </div>
      )}
    </section>
  );
}

export default function UniversalPriceHistory(
  props: Props
) {
  const selection =
    props.selection ?? RAW_SELECTION;

  const identityKey = JSON.stringify([
    props.providerId,
    normalize(props.printing),
    selection.listingType,
    selection.listingType === "graded"
      ? normalize(selection.grade)
      : null,
  ]);

  return (
    <HistoryPanel
      key={identityKey}
      {...props}
      selection={selection}
    />
  );
}
