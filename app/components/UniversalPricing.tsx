"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useUniversalPricing } from "../../lib/use-universal-pricing";

import UniversalPriceHistory from "./UniversalPriceHistory";

import type {
  CompSelection,
  SoldCompResult,
} from "../../lib/tcgapi-sold-comps";

type UniversalPricingProps = {
  providerId: string;
  printing: string;
  cardName?: string;
  marketPrice?: number | null;
  currency?: string | null;
  selection?: CompSelection;
  showCalculator?: boolean;
  defaultPercentage?: number;
  className?: string;
  autoLoadPricing?: boolean;
  onPricingChange?: (pricing: SoldCompResult) => void;
  onOfferChange?: (
    offer: number | null
  ) => void;
};

const PERCENTAGE_STORAGE_KEY =
  "mintradar:pricing:buy-percentage";

const PRESETS = [
  60,
  70,
  75,
  80,
  85,
  90,
];

const RAW_SELECTION: CompSelection = {
  listingType: "raw",
};

function validPrice(
  value: unknown
): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0
  );
}

function clampPercentage(
  value: number
): number {
  if (!Number.isFinite(value)) {
    return 80;
  }

  return Math.max(
    0,
    Math.min(100, Math.round(value))
  );
}

function formatMoney(
  value: number | null | undefined,
  currency: string | null,
  wholeDollars = false
): string {
  if (!validPrice(value)) {
    return "Unavailable";
  }

  const digits = wholeDollars ? 0 : 2;

  if (!currency) {
    return value.toLocaleString("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(digits)}`;
  }
}

function formatDate(
  value: string | null | undefined
): string {
  if (!value) return "Date unavailable";

  const parsed = new Date(value);

  if (
    !Number.isFinite(parsed.getTime())
  ) {
    return "Date unavailable";
  }

  return parsed.toLocaleDateString(
    "en-US",
    {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }
  );
}

function safeEbayUrl(
  value: string
): string | null {
  try {
    const url = new URL(value);

    if (
      url.protocol !== "https:" ||
      url.hostname !== "www.ebay.com" ||
      url.username ||
      url.password ||
      url.port ||
      !/^\/itm\/\d{9,16}\/?$/.test(
        url.pathname
      )
    ) {
      return null;
    }

    return (
      "https://www.ebay.com" +
      url.pathname
    );
  } catch {
    return null;
  }
}

function parseBaseValue(
  value: string
): number | null {
  const cleaned = value.trim();

  if (
    !cleaned ||
    !/^\d+(?:\.\d{0,2})?$/.test(
      cleaned
    )
  ) {
    return null;
  }

  const amount = Number(cleaned);

  if (
    !Number.isFinite(amount) ||
    amount < 0 ||
    amount > 100000000
  ) {
    return null;
  }

  return amount;
}

function averagePrices(
  values: number[]
): number | null {
  const valid = values.filter(
    validPrice
  );

  if (!valid.length) {
    return null;
  }

  const cents = valid.reduce(
    (total, value) =>
      total + Math.round(value * 100),
    0
  );

  return (
    Math.round(cents / valid.length) /
    100
  );
}

function PriceTile({
  label,
  value,
  detail,
  highlight = false,
}: {
  label: string;
  value: string;
  detail?: string;
  highlight?: boolean;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-white/10 bg-white/[0.035] p-3 sm:p-4">
      <div className="text-xs font-medium text-zinc-400">
        {label}
      </div>

      <div
        className={[
          "mt-1 break-words font-bold tabular-nums",
          value === "Unavailable"
            ? "text-sm text-zinc-500"
            : "text-xl sm:text-2xl",
          value !== "Unavailable"
            ? highlight
              ? "text-emerald-400"
              : "text-white"
            : "",
        ].join(" ")}
      >
        {value}
      </div>

      {detail && (
        <div className="mt-1 text-[11px] leading-relaxed text-zinc-500">
          {detail}
        </div>
      )}
    </div>
  );
}

export default function UniversalPricing(
  props: UniversalPricingProps
) {
  const selection =
    props.selection ?? RAW_SELECTION;

  const identityKey = JSON.stringify([
    props.providerId,
    props.printing,
    selection.listingType,
    selection.listingType === "graded"
      ? selection.grade
      : null,
    props.currency ?? null,
  ]);

  // Reset card-specific pricing and exclusions
  // whenever the exact card identity changes.

  return (
    <UniversalPricingPanel
      key={identityKey}
      {...props}
      selection={selection}
    />
  );
}

function UniversalPricingPanel({
  providerId,
  printing,
  cardName,
  marketPrice = null,
  currency = null,
  selection = RAW_SELECTION,
  showCalculator = false,
  defaultPercentage = 80,
  className = "",
  onOfferChange,
  autoLoadPricing = false,
  onPricingChange,
}: UniversalPricingProps) {
  const { pricing, loading, error, load } = useUniversalPricing({
    providerId,
    printing,
    selection,
  }, { autoLoad: autoLoadPricing });

  useEffect(() => {
    if (pricing) onPricingChange?.(pricing);
  }, [pricing, onPricingChange]);

  const [excludedIds, setExcludedIds] =
    useState<string[]>([]);

  const [percentage, setPercentage] =
    useState(
      clampPercentage(
        defaultPercentage
      )
    );

  const [
    preferenceLoaded,
    setPreferenceLoaded,
  ] = useState(false);

  const [
    manualBase,
    setManualBase,
  ] = useState<string | null>(null);

  const offerCallbackRef =
    useRef(onOfferChange);

  const isRaw =
    selection.listingType === "raw";

  const grade =
    selection.listingType === "graded"
      ? selection.grade
      : null;

  useEffect(() => {
    offerCallbackRef.current =
      onOfferChange;
  }, [onOfferChange]);

  useEffect(() => {
    try {
      const stored =
        window.localStorage.getItem(
          PERCENTAGE_STORAGE_KEY
        );

      if (
        stored !== null &&
        stored.trim() !== ""
      ) {
        const parsed = Number(stored);

        if (
          Number.isFinite(parsed) &&
          parsed >= 0 &&
          parsed <= 100
        ) {
          setPercentage(
            clampPercentage(parsed)
          );
        }
      }
    } catch {
      // Storage may be unavailable in
      // private browsing environments.
    }

    setPreferenceLoaded(true);
  }, []);

  useEffect(() => {
    if (!preferenceLoaded) return;

    try {
      window.localStorage.setItem(
        PERCENTAGE_STORAGE_KEY,
        String(percentage)
      );
    } catch {
      // Pricing remains usable even
      // when preferences cannot persist.
    }
  }, [
    percentage,
    preferenceLoaded,
  ]);

  useEffect(() => {
    if (!pricing) return;
    const availableIds = new Set(pricing.recentSales.map((sale) => sale.id));
    setExcludedIds((previous) => previous.filter((id) => availableIds.has(id)));
  }, [pricing]);

  const reportedCurrency =
    pricing?.currency ?? null;

  const displayCurrency =
    pricing
      ? reportedCurrency
      : currency;

  const displayedMarket = isRaw
    ? pricing
      ? pricing.market.price
      : marketPrice
    : null;

  const sales = useMemo(
    () =>
      pricing?.recentSales ?? [],
    [pricing]
  );

  const includedSales = useMemo(
    () =>
      sales.filter(
        (sale) =>
          !excludedIds.includes(
            sale.id
          )
      ),
    [sales, excludedIds]
  );

  const adjustedAverage = useMemo(
    () =>
      averagePrices(
        includedSales.map(
          (sale) => sale.price
        )
      ),
    [includedSales]
  );

  const hasExclusions =
    excludedIds.length > 0;

  // Automatically follow the adjusted
  // comp average until the vendor
  // manually enters a different value.

  const automaticBase =
    adjustedAverage !== null &&
    displayCurrency === "USD"
      ? adjustedAverage.toFixed(2)
      : "";

  const baseInput =
    manualBase ?? automaticBase;

  const baseValue =
    parseBaseValue(baseInput);

  // A manually entered amount is a
  // vendor's explicit USD valuation.
  // Unverified provider currency is
  // never silently converted to USD.

  const offer =
    baseValue !== null
      ? Math.round(
          baseValue *
            (percentage / 100)
        )
      : null;

  const effectivePercentage =
    baseValue !== null &&
    baseValue > 0 &&
    offer !== null
      ? (offer / baseValue) * 100
      : null;

  const grossSpread =
    baseValue !== null &&
    offer !== null
      ? baseValue - offer
      : null;

  useEffect(() => {
    offerCallbackRef.current?.(
      showCalculator ? offer : null
    );
  }, [offer, showCalculator]);

  function toggleSale(id: string) {
    setExcludedIds((previous) =>
      previous.includes(id)
        ? previous.filter(
            (item) => item !== id
          )
        : [...previous, id]
    );
  }

  function resetComps() {
    setExcludedIds([]);
    setManualBase(null);
  }

  function useCompAverage() {
    if (
      adjustedAverage === null ||
      displayCurrency !== "USD"
    ) {
      return;
    }

    setManualBase(null);
  }

  function loadPricing() {
    if (!loading) load(Boolean(pricing));
  }

  return (
    <section
      className={[
        "w-full min-w-0 rounded-2xl border border-white/10 bg-zinc-950 p-4 text-white sm:p-5",
        className,
      ].join(" ")}
    >
      {/* HEADER */}

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-zinc-500">
            MintRadar Market Intelligence
          </div>

          <h3 className="mt-1 text-lg font-bold">
            Market & Sold Pricing
          </h3>

          {cardName && (
            <p className="mt-1 break-words text-sm text-zinc-400">
              {cardName}
            </p>
          )}

          <div className="mt-2 flex flex-wrap gap-2">
            <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-zinc-300">
              {printing}
            </span>

            <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-zinc-300">
              {isRaw
                ? "Raw"
                : grade}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={loadPricing}
          disabled={loading}
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-400 transition hover:bg-emerald-500/20 disabled:cursor-wait disabled:opacity-50"
        >
          {loading
            ? "Loading..."
            : pricing
              ? "Refresh pricing"
              : "Load sold comps"}
        </button>
      </div>

      {/* ERROR / REQUEST STATUS */}

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs leading-relaxed text-amber-300"
        >
          {error}

          {pricing && (
            <div className="mt-1">
              Previously loaded pricing
              remains visible.
            </div>
          )}
        </div>
      )}

      {/* MARKET INTELLIGENCE */}

      <div className="mt-4 grid grid-cols-2 gap-2 sm:gap-3">
        <PriceTile
          label="TCGplayer Market"
          value={formatMoney(
            displayedMarket,
            displayCurrency
          )}
          detail={
            !isRaw
              ? "Raw market only"
              : pricing?.market.asOf
                ? `As of ${formatDate(
                    pricing.market.asOf
                  )}`
                : "Provider market price"
          }
          highlight
        />

        <PriceTile
          label="eBay 30-Day Median"
          value={formatMoney(
            pricing?.ebay.median30d,
            displayCurrency
          )}
          detail={
            pricing?.ebay.coverageDays !==
              null &&
            pricing?.ebay.coverageDays !==
              undefined
              ? `${pricing.ebay.coverageDays} days of reported coverage`
              : "Provider-reported sold median"
          }
        />

        <PriceTile
          label={
            hasExclusions
              ? "Adjusted Sold Average"
              : "Last 5 Sold Average"
          }
          value={formatMoney(
            adjustedAverage,
            displayCurrency
          )}
          detail={
            pricing
              ? `${includedSales.length} comparable sales included`
              : "Load sold comps"
          }
          highlight
        />

        <PriceTile
          label="Most Recent Sale"
          value={formatMoney(
            pricing?.ebay.latestSalePrice,
            displayCurrency
          )}
          detail={
            pricing?.ebay.latestSaleDate
              ? formatDate(
                  pricing.ebay.latestSaleDate
                )
              : "Provider-reported sale"
          }
        />
      </div>

      {!displayCurrency && (
        <p className="mt-2 text-[11px] text-amber-400">
          Provider currency is unverified.
          Automatic USD valuation is
          disabled until currency is
          established.
        </p>
      )}

      {pricing && (
        <div className="mt-3 space-y-1 text-[11px] leading-relaxed text-zinc-500">
          <p>
            {isRaw
              ? "Raw sold pricing may include multiple card conditions."
              : `Sold pricing restricted to ${grade}.`}
          </p>

          {pricing.ebay.asOf && (
            <p>
              Sold data as of{" "}
              {formatDate(
                pricing.ebay.asOf
              )}
            </p>
          )}

          <p>
            Retrieved{" "}
            {formatDate(
              pricing.fetchedAt
            )}
            {pricing.fromCache
              ? " · Cached response"
              : ""}
          </p>
        </div>
      )}

      {/* HISTORICAL PRICING */}

      <div className="mt-5">
        <UniversalPriceHistory
          providerId={providerId}
          printing={printing}
          cardName={cardName}
          selection={selection}
          marketPrice={displayedMarket}
          ebayMedian30d={
            pricing?.ebay.coverageDays === 30
              ? pricing.ebay.median30d
              : null
          }
          currency={displayCurrency}
        />
      </div>

      {/* INDIVIDUAL SOLD COMPS */}

      <div className="mt-5 border-t border-white/10 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold">
              Last 5 eBay Sold Listings
            </h4>

            <p className="mt-1 text-xs text-zinc-500">
              Exclude sales that do not
              represent your card.
            </p>
          </div>

          {sales.length > 0 && (
            <button
              type="button"
              onClick={resetComps}
              className="rounded-md px-2 py-1 text-xs font-medium text-zinc-400 hover:bg-white/5 hover:text-white"
            >
              Reset comps
            </button>
          )}
        </div>

        {!pricing && (
          <div className="mt-3 rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-zinc-500">
            Load sold comps to retrieve
            individual eBay transactions.
          </div>
        )}

        {pricing &&
          sales.length === 0 && (
            <div className="mt-3 rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-zinc-500">
              No comparable individual
              sales are available for
              this selection.
            </div>
          )}

        {sales.length > 0 && (
          <div className="mt-3 divide-y divide-white/10">
            {sales.map((sale) => {
              const included =
                !excludedIds.includes(
                  sale.id
                );

              const ebayUrl =
                safeEbayUrl(sale.url);

              return (
                <div
                  key={sale.id}
                  className={[
                    "flex items-start gap-3 py-3 transition",
                    included
                      ? ""
                      : "opacity-45",
                  ].join(" ")}
                >
                  <input
                    type="checkbox"
                    checked={included}
                    onChange={() =>
                      toggleSale(
                        sale.id
                      )
                    }
                    aria-label={`Include sale: ${sale.title}`}
                    className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-emerald-500"
                  />

                  <div className="min-w-0 flex-1">
                    <div
                      className={[
                        "break-words text-xs font-medium leading-relaxed sm:text-sm",
                        included
                          ? "text-zinc-200"
                          : "text-zinc-400 line-through",
                      ].join(" ")}
                    >
                      {sale.title}
                    </div>

                    <div className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-[11px] text-zinc-500">
                      <span>
                        {formatDate(
                          sale.soldDate
                        )}
                      </span>

                      <span>
                        {sale.grade ||
                          sale.condition ||
                          "Raw"}
                      </span>

                      {sale.bestOffer ===
                        true && (
                        <span className="text-emerald-500">
                          Best Offer
                          accepted
                        </span>
                      )}
                    </div>

                    {ebayUrl && (
                      <a
                        href={ebayUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-block text-[11px] font-medium text-sky-400 hover:underline"
                      >
                        View eBay sale ↗
                      </a>
                    )}
                  </div>

                  <div
                    className={[
                      "shrink-0 text-sm font-bold tabular-nums",
                      included
                        ? "text-white"
                        : "text-zinc-400 line-through",
                    ].join(" ")}
                  >
                    {formatMoney(
                      sale.price,
                      displayCurrency
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {pricing && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/[0.035] p-3">
            <span className="text-xs text-zinc-400">
              {includedSales.length} of{" "}
              {sales.length} comps
              included
            </span>

            <span className="text-sm font-bold tabular-nums text-emerald-400">
              {formatMoney(
                adjustedAverage,
                displayCurrency
              )}
            </span>
          </div>
        )}

        {pricing &&
          pricing.withheldSalesCount >
            0 && (
            <p className="mt-2 text-[11px] text-zinc-500">
              {pricing.withheldSalesCount}{" "}
              invalid or conflicting
              provider sale records were
              withheld.
            </p>
          )}
      </div>

      {/* VENDOR CALCULATOR */}

      {showCalculator && (
        <div className="mt-5 border-t border-white/10 pt-4">
          <h4 className="text-sm font-semibold">
            Vendor Pricing Calculator
          </h4>

          <div className="mt-4">
            <label className="block text-xs font-medium text-zinc-400">
              Base Value (USD)

              <div className="mt-2 flex flex-wrap items-center gap-2">
                <div className="flex min-w-[120px] flex-1 items-center rounded-lg border border-white/15 bg-black px-3 focus-within:border-emerald-500/50">
                  <span className="text-lg text-zinc-500">
                    $
                  </span>

                  <input
                    type="text"
                    inputMode="decimal"
                    value={baseInput}
                    placeholder="0.00"
                    onChange={(event) =>
                      setManualBase(
                        event.target.value
                      )
                    }
                    aria-invalid={
                      baseInput !== "" &&
                      baseValue === null
                    }
                    className="w-full min-w-0 bg-transparent px-2 py-3 text-lg font-semibold tabular-nums text-white outline-none placeholder:text-zinc-600"
                  />
                </div>

                <button
                  type="button"
                  onClick={
                    useCompAverage
                  }
                  disabled={
                    adjustedAverage ===
                      null ||
                    displayCurrency !==
                      "USD"
                  }
                  className="rounded-lg border border-white/10 px-3 py-3 text-xs font-medium text-zinc-300 hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-30"
                >
                  Use comp avg.
                </button>
              </div>
            </label>

            {baseInput !== "" &&
              baseValue === null && (
                <p className="mt-2 text-xs text-amber-400">
                  Enter a valid positive
                  amount with up to two
                  decimal places, or zero.
                </p>
              )}

            <p className="mt-2 text-[11px] text-zinc-500">
              {manualBase !== null
                ? "Manual valuation"
                : automaticBase
                  ? "Automatically follows your included sold comps"
                  : "Enter your own USD valuation or load verified-currency comps"}
            </p>
          </div>

          {/* PERCENTAGE SLIDER */}

          <div className="mt-5">
            <label className="block">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-400">
                  Buying Percentage
                </span>

                <span className="text-2xl font-bold tabular-nums text-emerald-400">
                  {percentage}%
                </span>
              </div>

              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={percentage}
                onChange={(event) =>
                  setPercentage(
                    clampPercentage(
                      Number(
                        event.target.value
                      )
                    )
                  )
                }
                className="mt-3 h-3 w-full cursor-pointer accent-emerald-500"
              />
            </label>

            <div className="mt-1 flex justify-between text-[10px] text-zinc-500">
              <span>0%</span>
              <span>50%</span>
              <span>100%</span>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
              {PRESETS.map(
                (preset) => (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={
                      percentage ===
                      preset
                    }
                    onClick={() =>
                      setPercentage(
                        preset
                      )
                    }
                    className={[
                      "rounded-lg border py-2 text-xs font-semibold transition",
                      percentage ===
                      preset
                        ? "border-emerald-500 bg-emerald-500/15 text-emerald-400"
                        : "border-white/10 bg-white/[0.025] text-zinc-400 hover:border-white/25 hover:text-white",
                    ].join(" ")}
                  >
                    {preset}%
                  </button>
                )
              )}
            </div>
          </div>

          {/* ROUNDED BUY OFFER */}

          <div className="mt-5 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] p-4">
            <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-emerald-400">
              Your Buy Offer
            </div>

            <div
              aria-live="polite"
              className="mt-1 break-words text-4xl font-bold tabular-nums text-emerald-400"
            >
              {offer !== null
                ? formatMoney(
                    offer,
                    "USD",
                    true
                  )
                : "—"}
            </div>

            <p className="mt-1 text-xs text-zinc-400">
              Rounded to the nearest
              dollar
            </p>

            <div className="mt-4 space-y-2 border-t border-white/10 pt-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-zinc-400">
                  Effective Buying %
                </span>

                <span className="text-xs font-semibold tabular-nums">
                  {effectivePercentage !==
                  null
                    ? `${effectivePercentage.toFixed(
                        1
                      )}%`
                    : "—"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-zinc-400">
                  Potential Gross Spread
                </span>

                <span className="text-xs font-semibold tabular-nums">
                  {grossSpread !== null
                    ? formatMoney(
                        Math.abs(
                          grossSpread
                        ),
                        "USD"
                      ).replace(
                        /^/,
                        grossSpread < 0
                          ? "-"
                          : ""
                      )
                    : "—"}
                </span>
              </div>
            </div>

            <p className="mt-3 text-[10px] leading-relaxed text-zinc-500">
              Gross spread is based on
              your entered valuation and
              excludes selling fees,
              shipping and other expenses.
            </p>
          </div>

          <p className="mt-3 text-[11px] text-zinc-500">
            Your buying percentage is
            remembered on this browser.
          </p>
        </div>
      )}

      {/* SOURCE DISCLOSURE */}

      <div className="mt-4 border-t border-white/10 pt-3 text-[10px] leading-relaxed text-zinc-500">
        Market and sold data supplied
        through TCG API. Provider-reported
        pricing is not an independent
        verification of each transaction.
        Confirm the exact card, printing,
        language and condition before
        making an offer.
      </div>
    </section>
  );
}
