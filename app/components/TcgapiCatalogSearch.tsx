
"use client";

import { useEffect, useRef, useState } from "react";
import { useUniversalPricing } from "../../lib/use-universal-pricing";
import type { SoldCompResult } from "../../lib/tcgapi-sold-comps";
import UniversalPricing from "./UniversalPricing";
import { useVendorAccess } from "../../lib/use-vendor-access";

const GAMES = [
  { label: "One Piece", slug: "one-piece-card-game" },
  { label: "Pokémon — International", slug: "pokemon" },
  { label: "Pokémon — Japan", slug: "pokemon-japan" },
  { label: "Magic: The Gathering", slug: "magic" },
  { label: "Yu-Gi-Oh!", slug: "yugioh" },
  { label: "Digimon", slug: "digimon-card-game" },
  { label: "Flesh and Blood", slug: "flesh-and-blood-tcg" },
  { label: "Weiss Schwarz", slug: "weiss-schwarz" },
  { label: "Star Wars Unlimited", slug: "star-wars-unlimited" },
  {
    label: "Riftbound",
    slug: "riftbound-league-of-legends-trading-card-game",
  },
  { label: "Gundam", slug: "gundam-card-game" },
] as const;

type MarketEvidence = {
  provider: string;
  marketPrice: number | null;
  lowPrice: number | null;
  medianPrice: number | null;
  lowestWithShipping: number | null;
  totalListings: number | null;
  marketPriceAsOf: string | null;
  priceUpdatedAt: string | null;
  currency: string | null;
  priceVerified: boolean;
};

type Candidate = {
  provider: string;
  providerId: string;
  tcgplayerId: string | null;
  providerSetId: string | null;
  name: string;
  game: string;
  setName: string | null;
  collectorNumber: string | null;
  numberStatus: string;
  rarity: string | null;
  printing: string | null;
  variant: string | null;
  language: string | null;
  providerLanguage: string | null;
  imageCandidate: string | null;
  productUrl: string | null;
  market: MarketEvidence;
  identityApproved: boolean;
  artworkApproved: boolean;
  rightsCleared: boolean;
};

type SearchResponse = {
  ok: boolean;
  error?: string;
  code?: string;
  query: string;
  game: string;
  page: number;
  pageSize: number;
  providerTotal: number;
  providerRecordCount: number;
  count: number;
  hasMore: boolean;
  candidates: Candidate[];
  excludedProducts: number;
  reviewItems: number;
  reviewReasons: string[];
  fetchedAt: string;
  fromCache: boolean;
  rateLimit: {
    dailyLimit: number | null;
    dailyRemaining: number | null;
    dailyReset: string | null;
  } | null;
  evaluationOnly: boolean;
  reviewRequired: boolean;
  commercialAccess: boolean;
};

type SearchSelection = {
  query: string;
  game: string;
  page: number;
};

type Props = {
  initialQuery?: string;
  initialCategory?: string;
};

const PAGE_SIZE = 20;

function gameForCategory(category?: string): string {
  switch (category) {
    case "Pokemon":
      return "pokemon";
    case "One Piece":
      return "one-piece-card-game";
    case "Magic: The Gathering":
      return "magic";
    case "Yu-Gi-Oh!":
      return "yugioh";
    default:
      return "one-piece-card-game";
  }
}

function normalizeQuery(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

function formatPrice(
  value: number | null | undefined,
  currency?: string | null
): string {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0
  ) {
    return "Unavailable";
  }

  if (currency === "USD") {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(value);
  }

  return value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDate(value?: string | null): string {
  if (!value) return "Unavailable";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Unavailable";
  }

  return (
    date.toLocaleString("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }) + " UTC"
  );
}

function safeImage(value?: string | null): string | null {
  if (!value) return null;

  try {
    const url = new URL(value);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port
    ) {
      return null;
    }

    if (
      ![
        "product-images.tcgplayer.com",
        "tcgplayer-cdn.tcgplayer.com",
      ].includes(url.hostname)
    ) {
      return null;
    }

    return url.href;
  } catch {
    return null;
  }
}

function safeProductUrl(
  value?: string | null
): string | null {
  if (!value) return null;

  try {
    const url = new URL(value);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !["www.tcgplayer.com", "tcgplayer.com"].includes(
        url.hostname
      ) ||
      !/^\/product\/\d+\/?$/.test(url.pathname)
    ) {
      return null;
    }

    return url.href;
  } catch {
    return null;
  }
}

function CandidateArtwork({
  candidate,
}: {
  candidate: Candidate;
}) {
  const image = safeImage(candidate.imageCandidate);
  const [failed, setFailed] = useState(false);

  return (
    <div className="aspect-[3/4] rounded-xl bg-black flex items-center justify-center overflow-hidden">
      {image && !failed ? (
        <img
          src={image}
          alt={candidate.name}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="w-full h-full object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <p className="text-zinc-500 text-xs text-center px-3">
          Provider artwork unavailable
        </p>
      )}
    </div>
  );
}

function CandidateCard({
  candidate,
  pricingExpanded,
  onTogglePricing,
  canUseBuyingCalculator,
  loadPagePricing,
}: {
  candidate: Candidate;
  pricingExpanded: boolean;
  onTogglePricing: () => void;
  canUseBuyingCalculator: boolean;
  loadPagePricing: boolean;
}) {
  const market = candidate.market;
  const productUrl = safeProductUrl(candidate.productUrl);

  const canLoadPricing =
    candidate.provider === "tcgapi" &&
    /^[1-9]\d{0,15}$/.test(candidate.providerId) &&
    Boolean(candidate.printing?.trim());

  const compact = useUniversalPricing({
    providerId: candidate.providerId,
    printing: candidate.printing ?? "",
    selection: { listingType: "raw" },
  }, { enabled: canLoadPricing, autoLoad: loadPagePricing });
  const [expandedQuote, setExpandedQuote] = useState<SoldCompResult | null>(null);
  const quote = expandedQuote && (!compact.pricing ||
    expandedQuote.fetchedAt >= compact.pricing.fetchedAt)
    ? expandedQuote : compact.pricing;
  const quoteCurrency = quote ? quote.currency : market.currency;
  const missing = compact.loading ? "Loading…" : quote || compact.status !== "idle"
    ? "Unavailable" : "Not loaded";
  const metrics = [
    { label: "TCGplayer Market", value: quote ? quote.market.price : market.marketPrice },
    { label: "eBay Last Sold", value: quote?.ebay.latestSalePrice },
    { label: "30 Day Median", value: quote?.ebay.coverageDays === 30 ? quote.ebay.median30d : null },
    { label: quote && quote.recentSalesCount < 5 && quote.recentSalesCount > 0
        ? `Last Sold eBay Average (Recent ${quote.recentSalesCount})` : "Last Sold eBay Average (Recent 5)", value: quote?.recentSalesAverage },
  ];


  const dialogRef = useRef<HTMLDialogElement>(null);
  const [offer, setOffer] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [cost, setCost] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [condition, setCondition] = useState("Near Mint");
  const [previewSaved, setPreviewSaved] = useState(false);
  const validDraft = cost.trim() !== "" && Number.isFinite(Number(cost)) && Number(cost) >= 0 && Number.isSafeInteger(Number(quantity)) && Number(quantity) > 0 && Number(quantity) <= 10000 && Number.isFinite(Number(cost) * Number(quantity));

  useEffect(() => {
    if (!pricingExpanded) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [pricingExpanded]);

  return (
    <article className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-950 p-3 flex flex-col">
      <CandidateArtwork key={`${candidate.providerId}:${candidate.imageCandidate}`} candidate={candidate} />
      <div className="min-w-0 flex-1">
          <h3 className="mt-2 font-bold text-white break-words">
            {candidate.name}
          </h3>

          <p className="text-zinc-400 text-xs mt-1">
            {candidate.setName || "Unknown set"}
          </p>

          <p className="text-zinc-400 text-xs mt-1">
            {candidate.collectorNumber
              ? `#${candidate.collectorNumber}`
              : "Unnumbered card"}
            {candidate.rarity
              ? ` · ${candidate.rarity}`
              : ""}
          </p>

          <div className="flex flex-wrap gap-1.5 mt-3">
            {candidate.variant && (
              <span className="rounded-md bg-emerald-400/10 border border-emerald-400/20 px-2 py-1 text-xs text-emerald-400">
                {candidate.variant}
              </span>
            )}

            {candidate.printing && (
              <span className="rounded-md bg-zinc-900 border border-zinc-800 px-2 py-1 text-xs text-zinc-300">
                {candidate.printing}
              </span>
            )}

          </div>

          {(
            <div className="rounded-xl bg-black border border-zinc-800 px-2 py-1 mt-4">
              <div className="divide-y divide-zinc-800">
                {metrics.map((metric, index) => (
                  <div key={metric.label} className="flex items-center justify-between gap-2 py-2">
                    <span className="min-w-0 text-zinc-400 text-[11px] leading-tight">{metric.label}</span>
                    <span className={`shrink-0 text-right tabular-nums ${metric.value == null ? "text-zinc-500 text-[10px]" : "text-emerald-400 font-bold text-xs"}`}>
                      {metric.value == null ? (index === 0 ? "Unavailable" : missing) : formatPrice(metric.value, quoteCurrency)}
                    </span>
                  </div>
                ))}
              </div>
              {!quoteCurrency && <p className="text-zinc-500 text-[10px] pb-1" title="Provider did not supply a currency">Currency: unknown</p>}
            </div>
          )}

      </div>
      <button type="button" disabled={!canLoadPricing} aria-haspopup="dialog" aria-expanded={pricingExpanded} onClick={onTogglePricing} className="mt-4 w-full rounded-lg border border-emerald-400/50 bg-emerald-400/10 px-3 py-3 text-xs font-bold text-emerald-400 hover:bg-emerald-400/20 disabled:opacity-40">
        {canLoadPricing ? "Market Intelligence" : "Exact printing required"}
      </button>
      {pricingExpanded && canLoadPricing && candidate.printing && (
        <dialog ref={dialogRef} aria-label={`Market Intelligence: ${candidate.name}`} onCancel={(event) => { event.preventDefault(); onTogglePricing(); }} onClick={(event) => { if (event.target === event.currentTarget) onTogglePricing(); }} className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-1rem)] max-w-4xl overflow-y-auto rounded-2xl border border-zinc-700 bg-zinc-950 p-0 text-white backdrop:bg-black/80">
          <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-zinc-800 bg-zinc-950 p-4">
            <h2 className="font-bold text-lg">Market Intelligence</h2>
            <button type="button" autoFocus onClick={onTogglePricing} className="rounded-lg border border-zinc-700 px-3 py-2 text-sm" aria-label="Close Market Intelligence">Close ×</button>
          </div>
          <div className="p-4 sm:p-6">
            <div className="flex items-start gap-4 mb-4">
              <div className="w-24 sm:w-32 shrink-0"><CandidateArtwork candidate={candidate} /></div>
              <div className="min-w-0">
                <h3 className="font-bold text-xl break-words">{candidate.name}</h3>
                <p className="text-sm text-zinc-400">{candidate.setName} · {candidate.collectorNumber}</p>
                <p className="text-xs text-emerald-400">{[candidate.variant, candidate.printing, "Raw"].filter(Boolean).join(" · ")}</p>
                {productUrl && <a href={productUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-emerald-400 underline">View TCGplayer Product</a>}
              </div>
            </div>
            <UniversalPricing
              providerId={candidate.providerId}
              printing={candidate.printing}
              cardName={candidate.name}
              marketPrice={market.marketPrice}
              currency={market.currency}
              selection={{ listingType: "raw" }}
              autoLoadPricing={loadPagePricing}
              onPricingChange={setExpandedQuote}
              showCalculator={canUseBuyingCalculator}
              onOfferChange={setOffer}
              defaultPercentage={80}
            />

            <p className="mt-2 text-[10px] leading-relaxed text-zinc-500">
              Search market snapshot:{" "}
              {market.marketPriceAsOf || "Unavailable"}
              {" · "}
              Updated {formatDate(market.priceUpdatedAt)}
            </p>

            {canUseBuyingCalculator && (
              <div className="mt-4 rounded-xl border border-zinc-800 p-4">
                <button type="button" className="w-full rounded-lg bg-emerald-400 py-3 font-bold text-black" onClick={() => { setCost(offer === null ? "" : String(offer)); setQuantity("1"); setCondition("Near Mint"); setPreviewSaved(false); setAdding(true); }}>+ Add to Inventory</button>
                {adding && (
                  <form className="mt-4 space-y-3" onSubmit={(event) => { event.preventDefault(); if (validDraft) setPreviewSaved(true); }}>
                    <p className="text-xs text-amber-400">Development preview only — no inventory records will be created.</p>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="text-sm">Purchase cost (USD)<input required type="number" min="0" step="0.01" value={cost} onChange={e => {setCost(e.target.value);setPreviewSaved(false);}} className="mt-1 w-full rounded-lg border border-zinc-700 bg-black p-2" /></label>
                      <label className="text-sm">Quantity<input required type="number" min="1" max="10000" step="1" value={quantity} onChange={e => {setQuantity(e.target.value);setPreviewSaved(false);}} className="mt-1 w-full rounded-lg border border-zinc-700 bg-black p-2" /></label>
                    </div>
                    <label className="block text-sm">Condition<select value={condition} onChange={e => {setCondition(e.target.value);setPreviewSaved(false);}} className="mt-1 w-full rounded-lg border border-zinc-700 bg-black p-2">{["Near Mint", "Lightly Played", "Moderately Played", "Heavily Played", "Damaged"].map(c => <option key={c}>{c}</option>)}</select></label>
                    <p className="text-sm">Total acquisition cost: {validDraft ? formatPrice(Number(cost)*Number(quantity), "USD") : "—"}</p>
                    <button type="submit" disabled={!validDraft} className="rounded-lg bg-emerald-400 px-4 py-2 font-bold text-black disabled:opacity-40">Test inventory addition</button>
                    <button type="button" onClick={() => {setAdding(false);setPreviewSaved(false);}} className="ml-3 text-sm text-zinc-400">Cancel</button>
                    {previewSaved && <p role="status" className="text-sm text-emerald-400">Preview validated: {quantity} × {candidate.name} · {condition} · {formatPrice(Number(cost)*Number(quantity), "USD")}. Nothing saved to inventory.</p>}
                  </form>
                )}
              </div>
            )}
            <details className="mt-3 text-zinc-400 text-xs">
              <summary className="cursor-pointer text-zinc-500">Provider diagnostics</summary>
              <div className="mt-2 space-y-1 break-words">
                <p>Unverified provider artwork</p>
                <p>Language unverified</p>
                <p>TCG API ID: {candidate.providerId}</p>
                <p>TCGplayer ID: {candidate.tcgplayerId || "Unavailable"}</p>
                <p>Provider language: {candidate.providerLanguage || "Not supplied"}</p>
                <p>Market as of: {market.marketPriceAsOf || "Unavailable"}</p>
                <p>Updated: {formatDate(market.priceUpdatedAt)}</p>
                {!quoteCurrency && <p>Currency unverified</p>}
                {quote && quote.ebay.coverageDays !== 30 && <p>Full 30-day coverage unavailable</p>}
                {compact.error && <p className="text-amber-400">{compact.error}</p>}
                {quote && <p>Pricing retrieved: {formatDate(quote.fetchedAt)}</p>}
                {productUrl && (
                  <a href={productUrl} target="_blank" rel="noopener noreferrer" className="inline-block text-emerald-400 underline">View TCGplayer Product</a>
                )}
              </div>
            </details>

          </div>
        </dialog>
      )}
    </article>
  );
}

export default function TcgapiCatalogSearch({
  initialQuery = "",
  initialCategory = "One Piece",
}: Props) {
  const { canUseBuyingCalculator } = useVendorAccess();
  const [expanded, setExpanded] = useState(false);
  const [loadPagePricing, setLoadPagePricing] = useState(false);
  const [input, setInput] = useState(initialQuery);
  const [game, setGame] = useState(
    gameForCategory(initialCategory)
  );

  const [result, setResult] =
    useState<SearchResponse | null>(null);

  const [activeSearch, setActiveSearch] =
    useState<SearchSelection | null>(null);

  const [expandedPricingKey, setExpandedPricingKey] =
    useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const requestRef = useRef<AbortController | null>(
    null
  );

  useEffect(() => {
    return () => requestRef.current?.abort();
  }, []);

  useEffect(() => {
    requestRef.current?.abort();
    requestRef.current = null;

    setInput(initialQuery);
    setGame(gameForCategory(initialCategory));
    setLoadPagePricing(false);
    setResult(null);
    setActiveSearch(null);
    setExpandedPricingKey(null);
    setError("");
    setLoading(false);
  }, [initialQuery, initialCategory]);

  async function search(
    selection: SearchSelection
  ) {
    const query = selection.query.trim();

    if (query.length < 2 || query.length > 150) {
      setError("Enter a search between 2 and 150 characters.");
      return;
    }

    requestRef.current?.abort();

    const controller = new AbortController();
    requestRef.current = controller;

    setLoading(true);
    setError("");
    setLoadPagePricing(false);
    setResult(null);
    setExpandedPricingKey(null);

    try {
      const params = new URLSearchParams({
        q: query,
        game: selection.game,
        page: String(selection.page),
        pageSize: String(PAGE_SIZE),
      });

      const response = await fetch(
        `/api/catalog/tcgapi?${params.toString()}`,
        {
          cache: "no-store",
          signal: controller.signal,
        }
      );

      const payload =
        (await response.json()) as SearchResponse;

      if (controller.signal.aborted) return;

      if (!response.ok || !payload.ok) {
        throw new Error(
          payload.error ||
            `Provider search failed (${response.status}).`
        );
      }

      if (
        !Array.isArray(payload.candidates) ||
        payload.evaluationOnly !== true ||
        payload.commercialAccess !== false ||
        payload.game !== selection.game ||
        typeof payload.query !== "string" ||
        normalizeQuery(payload.query) !==
          normalizeQuery(query) ||
        payload.page !== selection.page
      ) {
        throw new Error(
          "Unexpected provider response. Results withheld."
        );
      }

      setResult(payload);
      setActiveSearch({
        query,
        game: selection.game,
        page: selection.page,
      });
    } catch (err) {
      if (controller.signal.aborted) return;

      setError(
        err instanceof Error
          ? err.message
          : "Provider search failed."
      );
    } finally {
      if (
        !controller.signal.aborted &&
        requestRef.current === controller
      ) {
        setLoading(false);
        requestRef.current = null;
      }
    }
  }

  function closePanel() {
    requestRef.current?.abort();
    requestRef.current = null;

    setLoading(false);
    setExpandedPricingKey(null);
    setExpanded(false);
  }

  // Never render this evaluation interface in a production build.
  if (process.env.NODE_ENV !== "development") {
    return null;
  }

  return (
    <section className="mt-7 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 md:p-5">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <p className="text-emerald-400 text-[10px] uppercase tracking-widest font-bold">
            MintRadar Provider Integration
          </p>

          <h2 className="font-black text-xl mt-1">
            Extended TCG Catalog
          </h2>

          <p className="text-zinc-500 text-xs mt-1">
            Search additional card printings and market intelligence.
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            expanded
              ? closePanel()
              : setExpanded(true)
          }
          aria-expanded={expanded}
          className="rounded-xl border border-emerald-400 text-emerald-400 font-bold text-sm px-4 py-2 hover:bg-emerald-400/10"
        >
          {expanded
            ? "Close Provider Search"
            : "Open Provider Search"}
        </button>
      </div>

      {expanded && (
        <>
          <p className="mt-4 text-xs text-zinc-400">
            Development evaluation only — not inventory eligible. Results are separate
            from the existing MintRadar catalog. Identity,
            language, artwork rights and pricing remain
            unverified.
          </p>

          <form
            className="flex flex-col md:flex-row gap-3 mt-5"
            onSubmit={(event) => {
              event.preventDefault();

              void search({
                query: input,
                game,
                page: 1,
              });
            }}
          >
            <select
              aria-label="Provider game"
              value={game}
              disabled={loading}
              onChange={(event) =>
                setGame(event.target.value)
              }
              className="rounded-xl border border-zinc-800 bg-black text-white px-3 py-3 text-sm"
            >
              {GAMES.map((item) => (
                <option
                  key={item.slug}
                  value={item.slug}
                >
                  {item.label}
                </option>
              ))}
            </select>

            <input
              aria-label="Provider card search"
              value={input}
              disabled={loading}
              maxLength={150}
              onChange={(event) =>
                setInput(event.target.value)
              }
              placeholder="Card name or number..."
              className="flex-1 min-w-0 rounded-xl border border-zinc-800 bg-black px-4 py-3 text-white"
            />

            <button
              type="submit"
              disabled={
                loading || input.trim().length < 2
              }
              className="rounded-xl bg-emerald-400 text-black font-black px-5 py-3 disabled:opacity-40"
            >
              {loading
                ? "Searching..."
                : "Search TCG API"}
            </button>
          </form>

          {error && (
            <p
              role="alert"
              className="mt-4 text-amber-400 text-sm"
            >
              {error}
            </p>
          )}

          {loading && (
            <p
              role="status"
              className="mt-5 text-zinc-400 text-sm"
            >
              Searching exact provider printings...
            </p>
          )}

          {result && !loading && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 mt-5">
                <p className="font-bold text-white">{result.candidates.length} cards found</p>
                <button type="button" disabled={loadPagePricing || !result.candidates.some(c => c.provider === "tcgapi" && /^[1-9]\d{0,15}$/.test(c.providerId) && c.printing?.trim())} onClick={() => setLoadPagePricing(true)} className="rounded-lg border border-emerald-400/50 px-4 py-2 text-sm font-bold text-emerald-400 disabled:opacity-50">{loadPagePricing ? "Pricing requested" : "Load Prices"}</button>
              </div>
              <details className="mt-2 text-xs text-zinc-500">
                <summary className="cursor-pointer">Developer diagnostics</summary>
                <div className="mt-2 space-y-1">
                  <p>{result.query} · Page {result.page} · {result.providerTotal} provider records</p>
                  <p>API allowance: {result.rateLimit?.dailyRemaining ?? "Unknown"}/{result.rateLimit?.dailyLimit ?? "Unknown"}</p>
                  <p>Retrieved: {formatDate(result.fetchedAt)} · {result.fromCache ? "Cached" : "Live provider response"}</p>
                  <p>{result.reviewItems} withheld for review · {result.excludedProducts} sealed products excluded</p>
                  <p>Up to three simultaneous pricing requests. Individual pricing can be refreshed in Market Intelligence.</p>
                </div>
              </details>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 mt-5">
                {result.candidates.map((candidate) => {
                  const candidateKey =
                    JSON.stringify([candidate.game, candidate.providerId, candidate.printing]);

                  return (
                    <CandidateCard
                      key={candidateKey}
                      candidate={candidate}
                      loadPagePricing={loadPagePricing}
                      canUseBuyingCalculator={canUseBuyingCalculator}
                      pricingExpanded={
                        expandedPricingKey === candidateKey
                      }
                      onTogglePricing={() =>
                        setExpandedPricingKey(
                          (previous) =>
                            previous === candidateKey
                              ? null
                              : candidateKey
                        )
                      }
                    />
                  );
                })}
              </div>

              {!result.candidates.length && (
                <p className="text-zinc-500 text-sm mt-5">
                  No eligible card candidates on this page.
                </p>
              )}

              {activeSearch &&
                (result.page > 1 || result.hasMore) && (
                  <nav
                    aria-label="Provider result pages"
                    className="flex justify-center items-center gap-3 mt-6"
                  >
                    <button
                      type="button"
                      disabled={loading || result.page <= 1}
                      onClick={() =>
                        void search({
                          ...activeSearch,
                          page: result.page - 1,
                        })
                      }
                      className="rounded-lg border border-zinc-700 px-4 py-2 text-sm disabled:opacity-40"
                    >
                      Previous
                    </button>

                    <span className="text-zinc-400 text-sm">
                      Page {result.page}
                    </span>

                    <button
                      type="button"
                      disabled={
                        loading ||
                        !result.hasMore ||
                        result.page >= 100
                      }
                      onClick={() =>
                        void search({
                          ...activeSearch,
                          page: result.page + 1,
                        })
                      }
                      className="rounded-lg border border-zinc-700 px-4 py-2 text-sm disabled:opacity-40"
                    >
                      Next
                    </button>
                  </nav>
                )}
            </>
          )}
        </>
      )}
    </section>
  );
}
