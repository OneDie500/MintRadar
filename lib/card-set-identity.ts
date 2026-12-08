export type CardSetIdentity = {
  setId?: string | null;
  setName?: string | null;
  language?: string | null;
};

export type SetTranslation = {
  setId: string;
  language: string;
  originalName: string;
  displayName: string;
  englishCounterpart: string;
  aliases: readonly string[];
};

const SET_TRANSLATIONS: readonly SetTranslation[] = [
  {
    setId: "neo1",
    language: "JP",
    originalName: "金、銀、新世界へ...",
    displayName: "Gold, Silver to a New World",
    englishCounterpart: "Neo Genesis",
    aliases: ["Gold Silver to a New World", "Neo Genesis", "Neo"],
  },
  {
    setId: "neo2",
    language: "JP",
    originalName: "遺跡をこえて...",
    displayName: "Crossing the Ruins",
    englishCounterpart: "Neo Discovery",
    aliases: ["Crossing the Ruins", "Neo Discovery", "Neo"],
  },
  {
    setId: "neo3",
    language: "JP",
    originalName: "めざめる伝説",
    displayName: "Awakening Legends",
    englishCounterpart: "Neo Revelation",
    aliases: ["Awakening Legends", "Neo Revelation", "Neo"],
  },
  {
    setId: "neo4",
    language: "JP",
    originalName: "闇、そして光へ...",
    displayName: "Darkness, and to Light",
    englishCounterpart: "Neo Destiny",
    aliases: ["Darkness and to Light", "Neo Destiny", "Neo"],
  },
];

export function normalizeSetSearchText(
  value: string | null | undefined
): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function getSetTranslation(
  identity: CardSetIdentity
): SetTranslation | null {
  const language = (identity.language ?? "")
    .trim()
    .toUpperCase();

  const setId = (identity.setId ?? "")
    .trim()
    .toLowerCase();

  const setName = normalizeSetSearchText(
    identity.setName
  );

  if (language !== "JP") {
    return null;
  }

  if (setId) {
    return SET_TRANSLATIONS.find(
      (entry) =>
        entry.language === language &&
        entry.setId === setId
    ) ?? null;
  }

  return SET_TRANSLATIONS.find(
    (entry) =>
      entry.language === language &&
      setName.length > 0 &&
      (
        normalizeSetSearchText(entry.originalName) === setName ||
        normalizeSetSearchText(entry.displayName) === setName ||
        normalizeSetSearchText(entry.englishCounterpart) === setName
      )
  ) ?? null;
}

export function getCardSetDisplay(
  identity: CardSetIdentity
) {
  const translation = getSetTranslation(identity);

  return {
    displayName:
      translation?.displayName ??
      identity.setName?.trim() ??
      "",
    englishCounterpart:
      translation?.englishCounterpart ?? null,
    originalName:
      translation?.originalName ??
      identity.setName ??
      null,
    translated: translation !== null,
  };
}

export function getCardSetSearchAliases(
  identity: CardSetIdentity
): string[] {
  const translation = getSetTranslation(identity);

  const values = [
    identity.setId,
    identity.setName,
    translation?.originalName,
    translation?.displayName,
    translation?.englishCounterpart,
    ...(translation?.aliases ?? []),
  ];

  return Array.from(
    new Set(
      values
        .map(normalizeSetSearchText)
        .filter(Boolean)
    )
  );
}

export function findTranslatedSetMatches(
  query: string,
  language?: string | null
): SetTranslation[] {
  const normalizedQuery = normalizeSetSearchText(query);
  const normalizedLanguage = (language ?? "")
    .trim()
    .toUpperCase();

  if (!normalizedQuery) {
    return [];
  }

  return SET_TRANSLATIONS.filter((entry) => {
    if (
      normalizedLanguage &&
      normalizedLanguage !== "ALL" &&
      entry.language !== normalizedLanguage
    ) {
      return false;
    }

    return getCardSetSearchAliases({
      setId: entry.setId,
      setName: entry.originalName,
      language: entry.language,
    }).some((alias) => alias === normalizedQuery);
  });
}