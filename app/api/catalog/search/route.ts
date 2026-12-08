import {
  NextRequest,
  NextResponse,
} from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getCardSetDisplay, getCardSetSearchAliases, findTranslatedSetMatches } from "../../../../lib/card-set-identity";

type CardRow = {
  external_id: string;
  data_source: string | null;
  name: string | null;
  set_name: string | null;
  card_number: string | null;
  image_url: string | null;
  category: string | null;
  rarity: string | null;
  edition: string | null;
  finish: string | null;
  language: "EN" | "JP" | "CN-TW" | "CN";
  variant: string | null;
  canonical_name: string | null;
  canonical_external_id: string | null;
  canonical_language: string | null;
  canonical_confidence: number | null;
};

type SetRow = {
  external_id: string;
  data_source: string;
  name: string;
  code: string | null;
  language: "EN" | "JP" | "CN-TW" | "CN";
};

type NormalizedCard = {
  external_id: string;
  data_source: string;
  name: string | null;
  set_name: string | null;
  set_id: string | null;
  set_display_name: string;
  english_counterpart: string | null;
  set_search_aliases: string[];
  card_number: string | null;
  category: "Pokemon";
  rarity: string | null;
  edition: string | null;
  finish: string | null;
  language: "EN" | "JP" | "CN-TW" | "CN";
  variant: string | null;
  canonical_name: string | null;
  canonical_external_id: string | null;
  canonical_language: string | null;
  canonical_confidence: number | null;
  illustrator: string | null;
  image_url: string | null;
};

type SetCandidate = {
  set: SetRow;
  sourceQuery: string;
  score: number;
};

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

const STOP_WORDS = new Set([
  "from",
  "in",
  "the",
  "set",
  "pokemon",
  "pokémon",
  "card",
  "cards",
]);

function getSupabaseClient() {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      "Supabase environment variables are not configured."
    );
  }

  return createClient(
    supabaseUrl,
    supabaseAnonKey,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    }
  );
}


// Process image lookups in small batches instead of firing up to 50
// expensive official-site searches simultaneously.
const IMAGE_LOOKUP_CONCURRENCY = 4;
const IMAGE_LOOKUP_TIMEOUT_MS = 20000;
const IMAGE_CACHE_SUCCESS_MS = 60 * 60 * 1000;
const IMAGE_CACHE_MISS_MS = 10 * 60 * 1000;
const IMAGE_CACHE_MAX_ENTRIES = 2000;

type ImageCacheEntry = {
  imageUrl: string | null;
  expiresAt: number;
};

// Best-effort process-local cache. It survives requests in a warm Next.js
// process but is not shared between serverless instances or restarts.
const imageLookupCache = new Map<string, ImageCacheEntry>();
const imageLookupInFlight = new Map<string, Promise<string | null>>();

function getCachedImage(key: string): string | null | undefined {
  const entry = imageLookupCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    imageLookupCache.delete(key);
    return undefined;
  }
  return entry.imageUrl;
}

function rememberImage(key: string, imageUrl: string | null) {
  if (imageLookupCache.size >= IMAGE_CACHE_MAX_ENTRIES) {
    const oldest = imageLookupCache.keys().next().value;
    if (oldest !== undefined) imageLookupCache.delete(oldest);
  }
  imageLookupCache.set(key, {
    imageUrl,
    expiresAt: Date.now() + (imageUrl ? IMAGE_CACHE_SUCCESS_MS : IMAGE_CACHE_MISS_MS),
  });
}

async function resolveMissingPokemonImage(
  origin: string,
  card: NormalizedCard
): Promise<string | null> {
  if (card.image_url || !card.name || card.data_source === "tcgapi_verified") return card.image_url;

  const params = new URLSearchParams({ name: card.name });
  if (card.set_name) params.set("setName", card.set_name);
  if (card.set_id) params.set("setId", card.set_id);
  if (card.card_number) params.set("cardNumber", card.card_number);
  params.set("language", card.language);
  if (card.variant) params.set("variant", card.variant);

  // Include the full resolver identity, not just the card number, so
  // different printings and languages cannot share cached artwork.
  const key = params.toString();
  const cached = getCachedImage(key);
  if (cached !== undefined) return cached;

  const existing = imageLookupInFlight.get(key);
  if (existing) return existing;

  const lookup = (async (): Promise<string | null> => {
    try {
      const response = await fetch(
        `${origin}/api/catalog/pokemon-image-fallback?${key}`,
        {
          cache: "no-store",
          signal: AbortSignal.timeout(IMAGE_LOOKUP_TIMEOUT_MS),
        }
      );

      if (!response.ok) {
        console.warn("Catalog image resolver HTTP error:", response.status,
          card.language, card.set_id, card.card_number);
        // Do not cache transport failures: they may be transient.
        return null;
      }

      const payload = await response.json();
      const imageUrl = payload?.ok && typeof payload.imageUrl === "string"
        && /^https:\/\//i.test(payload.imageUrl)
        ? payload.imageUrl
        : null;

      // A valid negative resolver response can be cached briefly.
      rememberImage(key, imageUrl);
      if (!imageUrl) {
        console.warn("Catalog image resolver found no verified image:",
          card.language, card.set_id, card.card_number,
          payload?.reason || payload?.provider || "unknown");
      }
      return imageUrl;
    } catch (error) {
      console.warn("Catalog image lookup failed:",
        card.language, card.set_id, card.card_number, error);
      // Timeouts and network errors must remain retryable.
      return null;
    }
  })();

  imageLookupInFlight.set(key, lookup);
  try {
    return await lookup;
  } finally {
    imageLookupInFlight.delete(key);
  }
}

async function enrichMissingPokemonImages(
  request: NextRequest,
  cards: NormalizedCard[]
): Promise<NormalizedCard[]> {
  const results = [...cards];
  const missingIndices = cards.flatMap((card, index) =>
    !card.image_url && card.name && card.data_source !== "tcgapi_verified" ? [index] : []
  );
  if (!missingIndices.length) return results;

  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < missingIndices.length) {
      const index = missingIndices[nextIndex++];
      const card = cards[index];
      const imageUrl = await resolveMissingPokemonImage(request.nextUrl.origin, card);
      if (imageUrl) results[index] = { ...card, image_url: imageUrl };
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(IMAGE_LOOKUP_CONCURRENCY, missingIndices.length) },
      () => worker())
  );
  return results;
}

export async function GET(
  request: NextRequest
) {
  try {
    const query =
      request.nextUrl.searchParams
        .get("q")
        ?.trim();

    const requestedPage =
      Number(
        request.nextUrl.searchParams.get(
          "page"
        ) || "1"
      );

    const requestedPageSize = Number(request.nextUrl.searchParams.get("pageSize") || String(DEFAULT_PAGE_SIZE));
    const pageSize = Number.isFinite(requestedPageSize)
      ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(requestedPageSize)))
      : DEFAULT_PAGE_SIZE;

    const page =
      Number.isFinite(requestedPage) &&
      requestedPage > 0
        ? Math.floor(requestedPage)
        : 1;

    if (!query) {
      return NextResponse.json(
        {
          error:
            "Search query is required.",
          results: [],
        },
        { status: 400 }
      );
    }

    const requestedLanguage = (request.nextUrl.searchParams.get("language") || "All").toUpperCase();
    const languageFilter: CardRow["language"] | null =
      requestedLanguage === "JP" || requestedLanguage === "EN" ||
      requestedLanguage === "CN" || requestedLanguage === "CN-TW"
        ? requestedLanguage
        : null;

    const supabase =
      getSupabaseClient();

    const fraction = query.normalize("NFKC").match(/\b(\d+)\s*\/\s*(\d+)\b/);
    const searchQuery = fraction ? query.normalize("NFKC").replace(fraction[0], fraction[1]) : query;
    const setCandidates =
      await findMatchingSets(
        supabase,
        searchQuery
      );

    const bestSetCandidate =
      setCandidates.find(candidate => isConfidentSetMatch(searchQuery, candidate)) || null;
    let interpretedSets: SetRow[] = [];
    let interpretedCardText = searchQuery;

    // Only let a set take over the search when the user's query
    // contains the complete set name/code. Loose partial matches
    // (for example "Ancient" -> "Ancient Origins") should not
    // hijack a normal card-name search such as "Ancient Mew".
    const bestSet =
      bestSetCandidate &&
      !fraction &&
      isConfidentSetMatch(
        searchQuery,
        bestSetCandidate
      )
        ? bestSetCandidate
        : null;

    const cardTextWithinSet =
      bestSet
        ? extractCardText(
            searchQuery,
            bestSet
          )
        : "";

    let matchingCards: CardRow[] = [];

    const aliasPieces = normalizeText(searchQuery).split(" ");
    let aliasMatch: { phrase: string; ids: string[]; japaneseOnly: boolean } | null = null;
    for (let size = aliasPieces.length; size >= 1 && !aliasMatch; size--) {
      for (let i = 0; i <= aliasPieces.length - size; i++) {
        const phrase = aliasPieces.slice(i, i + size).join(" ");
        const matches = findTranslatedSetMatches(phrase);
        if (!matches.length) continue;
        const japaneseOnly = matches.every(m =>
          phrase !== normalizeText(m.englishCounterpart) &&
          phrase !== normalizeText(m.setId) && phrase !== "neo"
        );
        aliasMatch = { phrase, ids: matches.map(m => m.setId), japaneseOnly };
        break;
      }
    }
    if (aliasMatch) {
      const { data, error } = await supabase.from("catalog_sets")
        .select("external_id,data_source,name,code,language")
        .eq("category", "Pokemon").eq("data_source", "tcgdex")
        .in("external_id", aliasMatch.ids);
      if (error) throw new Error(`Pokémon alias set lookup failed: ${error.message}`);
      const sets = ((data ?? []) as SetRow[]).filter(set =>
        (!languageFilter || set.language === languageFilter) &&
        (!aliasMatch!.japaneseOnly || set.language === "JP"));
      const text = (` ${normalizeText(searchQuery)} `)
        .replace(` ${aliasMatch.phrase} `, " ").trim();
      interpretedSets = sets;
      interpretedCardText = text;
      const groups = await Promise.all(sets.map(set => searchWithinSet(supabase, set, text)));
      matchingCards = balanceCardsByLanguage(mergeCardRows(...groups));
    } else if (bestSet) {
      // EN and JP sets can share a TCGdex ID while having different names.
      // A search for either localized set name or its code must discover
      // both printings, unless a language was explicitly requested.
      const equivalentSets = await supabase
        .from("catalog_sets")
        .select("external_id,data_source,name,code,language")
        .eq("data_source", bestSet.set.data_source)
        .eq("category", "Pokemon")
        .eq("external_id", bestSet.set.external_id);

      if (equivalentSets.error) {
        throw new Error(`Pokémon equivalent-set lookup failed: ${equivalentSets.error.message}`);
      }

      const sets = ((equivalentSets.data ?? []) as SetRow[])
        .filter((set) => !languageFilter || set.language === languageFilter);
      interpretedSets = sets;
      interpretedCardText = cardTextWithinSet;
      const groups = await Promise.all(
        sets.map((set) => searchWithinSet(supabase, set, cardTextWithinSet))
      );
      matchingCards = balanceCardsByLanguage(mergeCardRows(...groups));
    } else if (languageFilter && !/\d/.test(query)) {
      // Preserve database-level pagination for ordinary language-specific
      // name searches. Set searches are handled above, before this branch.
      const direct = await searchCardsByNamePaged(
        supabase, query, languageFilter, page, pageSize
      );
      const results = await enrichMissingPokemonImages(
        request, direct.rows.map(normalizeCard)
      );
      return NextResponse.json({
        query, page, pageSize, count: results.length,
        total: direct.total,
        totalPages: Math.ceil(direct.total / pageSize),
        hasMore: page * pageSize < direct.total,
        matchedSets: [],
        parsedSearch: { set: null, language: languageFilter, cardText: query },
        results,
      });
    } else {
      const directMatches = await searchCardsByName(supabase, searchQuery, languageFilter);
      const numericSetMatches = fraction ? [] : await searchNumericSetInterpretations(
        supabase, searchQuery, setCandidates
      );
      matchingCards = balanceCardsByLanguage(
        mergeCardRows(directMatches, numericSetMatches)
      );
    }

    if (languageFilter) {
      matchingCards = matchingCards.filter(card => card.language === languageFilter);
    }

    if (fraction) {
      matchingCards = matchingCards.filter(card => {
        const parts = (card.card_number ?? "").split("/");
        const denominator = printedDenominator(card);
        return normalizeCollectorNumber(parts[0]) === normalizeCollectorNumber(fraction[1]) &&
          (denominator === null || denominator === normalizeCollectorNumber(fraction[2]));
      });
    }

    // Stable sorting preserves language balancing within equal relevance tiers.
    const rankingText = interpretedCardText.replace(/\b\d+[a-z]*\b/gi, "").trim();
    matchingCards.sort((a, b) => {
      const verified = (card: CardRow) => fraction && printedDenominator(card) === normalizeCollectorNumber(fraction[2]) ? 1 : 0;
      return verified(b) - verified(a) || nameRelevance(b, rankingText) - nameRelevance(a, rankingText);
    });
    const start =
      (page - 1) * pageSize;
    const end =
      start + pageSize;

    const pageRows =
      matchingCards.slice(
        start,
        end
      );

    const results =
      pageRows.map(
        normalizeCard
      );

    // ROUND 7:
    // Fill only missing catalog images using MintRadar's existing
    // Pokémon fallback. Existing catalog images remain untouched here;
    // broken URLs are handled by the browser/card resolver path.
    const enrichedResults =
      await enrichMissingPokemonImages(
        request,
        results
      );

    return NextResponse.json({
      query,
      page,
      pageSize,
      count: enrichedResults.length,
      total: matchingCards.length,
      totalPages: Math.ceil(matchingCards.length / pageSize),
      hasMore:
        end < matchingCards.length,

      matchedSets: interpretedSets.map(set => ({
        id: set.external_id,
        name: getCardSetDisplay({ setId: set.external_id, setName: set.name, language: set.language }).displayName,
        language: set.language,
        score: 1000,
      })),
      parsedSearch: {
        set: interpretedSets.length === 1
          ? getCardSetDisplay({ setId: interpretedSets[0].external_id, setName: interpretedSets[0].name, language: interpretedSets[0].language }).displayName
          : null,
        language: languageFilter ?? (interpretedSets.length && interpretedSets.every(set => set.language === interpretedSets[0].language) ? interpretedSets[0].language : null),
        cardText: interpretedCardText || null,
      },

      results: enrichedResults,
    });
  } catch (error) {
    console.error(
      "MintRadar Pokémon catalog search error:",
      error
    );

    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Something went wrong while searching the catalog.",
        results: [],
      },
      { status: 500 }
    );
  }
}

async function findMatchingSets(
  supabase: ReturnType<
    typeof getSupabaseClient
  >,
  query: string
): Promise<SetCandidate[]> {
  const searchPieces =
    buildSetSearchPieces(query);

  if (
    searchPieces.length === 0
  ) {
    return [];
  }

  const searches =
    await Promise.all(
      searchPieces.map(
        async (piece) => {
          const safePiece =
            escapeLikePattern(piece);

          const { data, error } =
            await supabase
              .from("catalog_sets")
              .select(
                "external_id,data_source,name,code,language"
              )
              .in("data_source", ["tcgdex", "tcgapi_verified"])
              .eq(
                "category",
                "Pokemon"
              )
              .or(
                `name.ilike.%${safePiece}%,code.ilike.%${safePiece}%`
              )
              .limit(20);

          if (error) {
            throw new Error(
              `Pokémon set search failed: ${error.message}`
            );
          }

          return {
            piece,
            sets:
              (data ?? []) as SetRow[],
          };
        }
      )
    );

  const candidates =
    new Map<
      string,
      SetCandidate
    >();

  for (
    const {
      piece,
      sets,
    } of searches
  ) {
    for (const set of sets) {
      const score =
        scoreSetMatch(
          query,
          piece,
          set
        );

      if (score <= 0) {
        continue;
      }

      const existing =
        candidates.get(
          `${set.data_source}:${set.language}:${set.external_id}`
        );

      if (
        !existing ||
        score > existing.score
      ) {
        candidates.set(
          `${set.data_source}:${set.language}:${set.external_id}`,
          {
            set,
            sourceQuery: piece,
            score,
          }
        );
      }
    }
  }

  return Array.from(
    candidates.values()
  ).sort(
    (a, b) =>
      b.score - a.score
  );
}

// Only explicitly known printed denominators; catalog card_count is not equivalent.
function printedDenominator(card: CardRow): string | null {
  const parts = (card.card_number ?? "").split("/");
  if (parts.length === 2 && /^\d+$/.test(parts[1].trim())) {
    return normalizeCollectorNumber(parts[1]);
  }
  if (card.data_source === "tcgdex" && card.language === "EN" &&
      deriveSetId(card.external_id, card.card_number) === "sv03.5") return "165";
  return null;
}

function nameRelevance(card: CardRow, query: string): number {
  const target = normalizeText(query);
  if (!target) return 0;
  const names = [card.name, card.canonical_name].map(name => normalizeText(name ?? ""));
  if (names.includes(target)) return 3;
  if (names.some(name => name.startsWith(target + " "))) return 2;
  if (names.some(name => (" " + name + " ").includes(" " + target + " "))) return 1;
  return 0;
}

function normalizeCollectorNumber(value: string): string {
  return value.trim().toLowerCase().replace(/^0+(?=\d)/, "");
}

function collectorNumberFilter(value: string): string {
  const normalized = normalizeCollectorNumber(value);
  const forms = new Set([value, normalized]);
  if (/^\d+[a-z]*$/.test(normalized)) {
    for (let i = 1; i <= 5; i++) forms.add("0".repeat(i) + normalized);
  }
  return [...forms].flatMap(form => [
    `card_number.ilike.${form}`, `card_number.ilike.${form}/%`
  ]).join(",");
}

async function searchWithinSet(
  supabase: ReturnType<
    typeof getSupabaseClient
  >,
  set: SetRow,
  cardText: string
): Promise<CardRow[]> {
  let request =
    supabase
      .from("cards")
      .select(
        "external_id,data_source,name,set_name,card_number,image_url,category,rarity,edition,finish,language,variant,canonical_name,canonical_external_id,canonical_language,canonical_confidence"
      )
      .eq("data_source", set.data_source)
      .eq(
        "category",
        "Pokemon"
      )
      .eq(
        "language",
        set.language
      )
      .like(
        "external_id",
        `${escapeLikePattern(
          set.external_id
        )}-%`
      );

  const localizedAliases = await discoverLocalizedNameAliases(supabase, cardText.replace(/\b\d+[a-z]*\b/gi, "").trim(), set.language);
  const searchWords =
    normalizeText(cardText)
      .split(" ")
      .filter(Boolean);

  for (
    const word of searchWords
  ) {
    if (/^\d+(?:[a-z]+)?$/.test(word)) {
      request = request.or(collectorNumberFilter(word));
      continue;
    }
    const safeWord =
      escapeLikePattern(word);

    request =
      request.or(
        [`name.ilike.%${safeWord}%`, `canonical_name.ilike.%${safeWord}%`, ...localizedAliases.map(alias => `name.ilike.%${escapeLikePattern(alias)}%`)].join(",")
      );
  }

  const { data, error } =
    await request
      .order(
        "card_number",
        { ascending: true }
      )
      .limit(1000);

  if (error) {
    throw new Error(
      `Pokémon set-card search failed: ${error.message}`
    );
  }

  return (data ?? []) as CardRow[];
}

// Learn localized spellings from cards already linked to English names.
// This is a read-only search expansion; it never assigns a canonical identity
// or an image to an unlinked card.
async function discoverLocalizedNameAliases(
  supabase: ReturnType<typeof getSupabaseClient>,
  query: string,
  language: CardRow["language"]
): Promise<string[]> {
  if (language === "EN" || !/^[a-z][a-z .'-]*$/i.test(query.trim())) return [];
  const clean = query.trim();
  if (clean.length < 3) return [];

  // Only exact canonical-name identities are eligible as translation seeds.
  // Avoid broad prefix matches (e.g. Pikachu VMAX is not a translation of Pikachu).
  const { data, error } = await supabase.from("cards")
    .select("name,canonical_name")
    .eq("data_source", "tcgdex")
    .eq("category", "Pokemon")
    .eq("language", language)
    .ilike("canonical_name", escapeLikePattern(clean))
    .limit(300);
  if (error || !data) return [];

  const candidates = new Map<string, number>();
  for (const row of data) {
    const localized = typeof row.name === "string" ? row.name.trim().normalize("NFKC") : "";
    if (!localized || localized.toLowerCase() === clean.toLowerCase()) continue;
    // A simple localized species/name spelling is safe to expand; names with
    // spaces, numbers, or Latin variant suffixes are not used as seeds.
    if (!/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・]{2,24}$/u.test(localized)) continue;
    candidates.set(localized, (candidates.get(localized) || 0) + 1);
  }
  // Restrict expansion to the most-supported spellings, avoiding accidental
  // aliases from a single incorrectly canonicalized catalog row.
  const ranked = [...candidates.entries()].sort((a,b) => b[1]-a[1] || a[0].length-b[0].length);
  if (!ranked.length) return [];
  const strongest = ranked[0][1];
  return ranked.filter(([,count]) => count >= Math.max(2, Math.ceil(strongest * 0.25)))
    .slice(0, 3).map(([name]) => name);
}

async function searchCardsByNamePaged(
  supabase: ReturnType<typeof getSupabaseClient>,
  query: string,
  language: CardRow["language"],
  page: number,
  pageSize: number
): Promise<{ rows: CardRow[]; total: number }> {
  const words = normalizeText(query).split(" ").filter(
    word => word.length > 0 && !STOP_WORDS.has(word)
  );
  if (!words.length) return { rows: [], total: 0 };

  const localizedAliases = await discoverLocalizedNameAliases(supabase, query, language);

  let request = supabase.from("cards")
    .select("external_id,data_source,name,set_name,card_number,image_url,category,rarity,edition,finish,language,variant,canonical_name,canonical_external_id,canonical_language,canonical_confidence", { count: "exact" })
    .in("data_source", ["tcgdex", "tcgapi_verified"])
    .eq("category", "Pokemon")
    .eq("language", language);

  for (const word of words) {
    const safe = escapeLikePattern(word);
    const aliasConditions = localizedAliases.map(alias => `name.ilike.%${escapeLikePattern(alias)}%`);
    request = request.or([`name.ilike.%${safe}%`, `canonical_name.ilike.%${safe}%`, ...aliasConditions].join(","));
  }

  const start = (page - 1) * pageSize;
  const { data, error, count } = await request
    .order("set_name", { ascending: true })
    .order("card_number", { ascending: true })
    .order("external_id", { ascending: true })
    .range(start, start + pageSize - 1);
  if (error) throw new Error(`Pokémon card search failed: ${error.message}`);
  return { rows: (data ?? []) as CardRow[], total: count ?? 0 };
}

async function searchCardsByName(
  supabase: ReturnType<
    typeof getSupabaseClient
  >,
  query: string,
  languageFilter: CardRow["language"] | null
): Promise<CardRow[]> {
  const words =
    normalizeText(query)
      .split(" ")
      .filter(
        (word) =>
          word.length > 0 &&
          !STOP_WORDS.has(word)
      );

  if (words.length === 0) {
    return [];
  }

  // Treat a standalone numeric / collector-number token as a card
  // number instead of forcing every token into the card name.
  //
  // Examples:
  //   "Gastly 177"       -> name: Gastly, number: 177
  //   "Gastly #177"      -> name: Gastly, number: 177
  //   "177 Gastly"       -> name: Gastly, number: 177
  //   "Gastly 177/162"   -> name: Gastly, number: 177
  //
  // We only do this when there is at least one non-number token so
  // normal card-name searching remains the primary behavior.
  const numberTokens =
    words.filter((word) =>
      /^\d+(?:[a-z]+)?$/.test(word)
    );

  const nameWords =
    words.filter(
      (word) =>
        !numberTokens.includes(word)
    );

  const cardNumber =
    numberTokens.length > 0
      ? numberTokens[
          numberTokens.length - 1
        ]
      : null;

  const effectiveNameWords =
    cardNumber
      ? nameWords
      : words;

  let request =
    supabase
      .from("cards")
      .select(
        "external_id,data_source,name,set_name,card_number,image_url,category,rarity,edition,finish,language,variant,canonical_name,canonical_external_id,canonical_language,canonical_confidence"
      )
      .in("data_source", ["tcgdex", "tcgapi_verified"])
      .eq(
        "category",
        "Pokemon"
      );

  if (languageFilter) request = request.eq("language", languageFilter);

  // Search both the physical/localized card name and the canonical
  // English name produced by MintRadar's multilingual Pokémon sync.
  // This lets a query such as "Pikachu" match Pikachu, ピカチュウ,
  // 皮卡丘, etc. without collapsing the regional printings together.
  for (
    const word of
    effectiveNameWords
  ) {
    const safeWord =
      escapeLikePattern(word);

    request =
      request.or(
        `name.ilike.%${safeWord}%,canonical_name.ilike.%${safeWord}%`
      );
  }

  if (cardNumber) {
    request = request.or(collectorNumberFilter(cardNumber));
  }

  const { data, error } =
    await request
      .order(
        "canonical_name",
        { ascending: true, nullsFirst: false }
      )
      .order(
        "name",
        { ascending: true }
      )
      .order(
        "set_name",
        { ascending: true }
      )
      .order(
        "card_number",
        { ascending: true }
      )
      .limit(1000);

  if (error) {
    throw new Error(
      `Pokémon card search failed: ${error.message}`
    );
  }

  return (data ?? []) as CardRow[];
}

async function searchNumericSetInterpretations(
  supabase: ReturnType<
    typeof getSupabaseClient
  >,
  query: string,
  setCandidates: SetCandidate[]
): Promise<CardRow[]> {
  const normalizedQuery =
    normalizeText(query);

  const queryWords =
    normalizedQuery
      .split(" ")
      .filter(Boolean);

  const numericTokens =
    queryWords.filter((word) =>
      /^\d+$/.test(word)
    );

  if (numericTokens.length === 0) {
    return [];
  }

  // A number beside a card name can legitimately mean either a
  // collector number or a numeric set name/code. Search both rather
  // than forcing one interpretation.
  //
  // Examples:
  //   "Gastly 177"    -> normal search can find Gastly #177
  //   "Charizard 151" -> numeric-set search can find Charizard in 151
  const candidateSets =
    setCandidates.filter(
      (candidate) => {
        const setName =
          normalizeText(
            candidate.set.name || ""
          );

        const setCode =
          normalizeText(
            candidate.set.code || ""
          );

        return numericTokens.some(
          (token) =>
            setName === token ||
            setCode === token
        );
      }
    );

  if (candidateSets.length === 0) {
    return [];
  }

  const matches =
    await Promise.all(
      candidateSets
        .slice(0, 5)
        .map(async (candidate) => {
          const setName =
            normalizeText(
              candidate.set.name || ""
            );

          const setCode =
            normalizeText(
              candidate.set.code || ""
            );

          const numericSetTokens =
            new Set(
              numericTokens.filter(
                (token) =>
                  setName === token ||
                  setCode === token
              )
            );

          const cardText =
            queryWords
              .filter(
                (word) =>
                  !numericSetTokens.has(word) &&
                  !STOP_WORDS.has(word)
              )
              .join(" ")
              .trim();

          if (!cardText) {
            return [];
          }

          return searchWithinSet(
            supabase,
            candidate.set,
            cardText
          );
        })
    );

  return mergeCardRows(
    ...matches
  );
}

function balanceCardsByLanguage(
  cards: CardRow[]
): CardRow[] {
  const languageOrder: CardRow["language"][] = [
    "EN",
    "JP",
    "CN-TW",
    "CN",
  ];

  const buckets = new Map<
    CardRow["language"],
    CardRow[]
  >();

  languageOrder.forEach((language) => {
    buckets.set(language, []);
  });

  cards.forEach((card) => {
    const bucket = buckets.get(card.language);

    if (bucket) {
      bucket.push(card);
    }
  });

  const balanced: CardRow[] = [];
  let index = 0;

  while (balanced.length < cards.length) {
    let added = false;

    for (const language of languageOrder) {
      const card = buckets.get(language)?.[index];

      if (card) {
        balanced.push(card);
        added = true;
      }
    }

    if (!added) {
      break;
    }

    index += 1;
  }

  return balanced;
}

function mergeCardRows(
  ...groups: CardRow[][]
): CardRow[] {
  const unique =
    new Map<string, CardRow>();

  for (const group of groups) {
    for (const card of group) {
      const key =
        `${card.data_source || ""}:${card.language}:${card.external_id}`;

      if (!unique.has(key)) {
        unique.set(key, card);
      }
    }
  }

  return Array.from(
    unique.values()
  );
}

function normalizeCard(
  card: CardRow
): NormalizedCard {
  const identity = { setId: deriveSetId(card.external_id, card.card_number), setName: card.set_name, language: card.language };
  const display = getCardSetDisplay(identity);
  return {
    set_display_name: display.displayName,
    english_counterpart: display.englishCounterpart,
    set_search_aliases: getCardSetSearchAliases(identity),
    external_id:
      card.external_id,
    data_source: card.data_source || "tcgdex",
    name: card.name,
    set_name: card.set_name,
    set_id:
      deriveSetId(
        card.external_id,
        card.card_number
      ),
    card_number:
      card.card_number,
    category: "Pokemon",
    rarity: card.rarity,
    edition: card.edition,
    finish: card.finish,
    language: card.language,
    variant: card.variant,
    canonical_name: card.canonical_name,
    canonical_external_id: card.canonical_external_id,
    canonical_language: card.canonical_language,
    canonical_confidence: card.canonical_confidence,
    illustrator: null,
    image_url: card.image_url,
  };
}

function deriveSetId(
  externalId: string,
  cardNumber: string | null
) {
  if (
    cardNumber &&
    externalId.endsWith(
      `-${cardNumber}`
    )
  ) {
    return externalId.slice(
      0,
      -(
        cardNumber.length + 1
      )
    );
  }

  const lastDash =
    externalId.lastIndexOf("-");

  return lastDash > 0
    ? externalId.slice(
        0,
        lastDash
      )
    : null;
}

function buildSetSearchPieces(
  query: string
) {
  const cleaned =
    normalizeText(query);

  const words =
    cleaned
      .split(" ")
      .filter(Boolean);

  const pieces =
    new Set<string>();

  if (cleaned) {
    pieces.add(cleaned);
  }

  words.forEach(
    (word) => {
      if (
        !STOP_WORDS.has(word)
      ) {
        pieces.add(word);
      }
    }
  );

  for (
    let size =
      Math.min(
        4,
        words.length
      );
    size >= 2;
    size--
  ) {
    for (
      let start = 0;
      start <=
      words.length - size;
      start++
    ) {
      const phrase =
        words
          .slice(
            start,
            start + size
          )
          .join(" ");

      if (phrase) {
        pieces.add(phrase);
      }
    }
  }

  return Array.from(
    pieces
  ).slice(0, 12);
}

function scoreSetMatch(
  fullQuery: string,
  sourcePiece: string,
  set: SetRow
) {
  const normalizedFull =
    normalizeText(fullQuery);

  const normalizedPiece =
    normalizeText(
      sourcePiece
    );

  const setName =
    normalizeText(
      set.name || ""
    );

  const setCode =
    normalizeText(
      set.code || ""
    );

  if (
    !normalizedPiece ||
    (!setName && !setCode)
  ) {
    return 0;
  }

  const shortSetName = setCode && setName.startsWith(`${setCode} `)
    ? setName.slice(setCode.length + 1)
    : setName;

  if (
    normalizedFull === setName ||
    normalizedFull === shortSetName ||
    normalizedFull === setCode
  ) {
    return 1000;
  }

  if (
    shortSetName &&
    shortSetName.includes(" ") &&
    normalizedFull.includes(shortSetName)
  ) {
    return (
      900 +
      setName.length
    );
  }

  if (
    setCode &&
    normalizedFull
      .split(" ")
      .includes(setCode)
  ) {
    return (
      880 +
      setCode.length
    );
  }

  if (
    normalizedPiece ===
      setName ||
    normalizedPiece ===
      setCode
  ) {
    return (
      800 +
      normalizedPiece.length
    );
  }

  if (
    setName.includes(
      normalizedPiece
    )
  ) {
    return (
      500 +
      normalizedPiece.length
    );
  }

  if (
    setCode.includes(
      normalizedPiece
    )
  ) {
    return (
      490 +
      normalizedPiece.length
    );
  }

  return 0;
}

function isConfidentSetMatch(
  query: string,
  candidate: SetCandidate
) {
  const normalizedQuery =
    normalizeText(query);

  const setName =
    normalizeText(
      candidate.set.name || ""
    );

  const setCode =
    normalizeText(
      candidate.set.code || ""
    );
  const shortSetName = setCode && setName.startsWith(`${setCode} `)
    ? setName.slice(setCode.length + 1)
    : setName;

  if (!normalizedQuery) {
    return false;
  }

  // Exact set-name or set-code search.
  if (
    normalizedQuery === setName ||
    normalizedQuery === shortSetName ||
    normalizedQuery === setCode
  ) {
    return true;
  }

  // A complete multi-word set name appearing in the query is
  // strong enough to interpret as a set-qualified card search.
  if (
    shortSetName &&
    shortSetName.includes(" ") &&
    normalizedQuery.includes(shortSetName)
  ) {
    return true;
  }

  // Set codes are intentionally compact identifiers. Require the
  // code to appear as its own token rather than as a substring.
  if (
    setCode &&
    normalizedQuery
      .split(" ")
      .includes(setCode)
  ) {
    return true;
  }

  return false;
}

function extractCardText(
  query: string,
  candidate: SetCandidate
) {
  const queryWords =
    normalizeText(query)
      .split(" ")
      .filter(Boolean);

  const setWords =
    normalizeText(
      candidate.set.name ||
        candidate.sourceQuery
    )
      .split(" ")
      .filter(Boolean);

  const codeWords =
    normalizeText(
      candidate.set.code || ""
    )
      .split(" ")
      .filter(Boolean);

  const sourceWords =
    normalizeText(
      candidate.sourceQuery
    )
      .split(" ")
      .filter(Boolean);

  const wordsToRemove =
    new Set([
      ...setWords,
      ...codeWords,
      ...sourceWords,
      ...STOP_WORDS,
    ]);

  return queryWords
    .filter(
      (word) =>
        !wordsToRemove.has(
          word
        )
    )
    .join(" ")
    .trim();
}

function escapeLikePattern(
  value: string
) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
}

function normalizeText(
  value: string
) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(
      /pokémon/g,
      "pokemon"
    )
    // Preserve Unicode letters, numbers, and combining marks so
    // Japanese/Chinese names remain searchable alongside English.
    .replace(
      /[^\p{L}\p{N}\p{M}]+/gu,
      " "
    )
    .trim()
    .replace(
      /\s+/g,
      " "
    );
}
