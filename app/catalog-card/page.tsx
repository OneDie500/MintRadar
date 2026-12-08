import CatalogCardClient from "./CatalogCardClient";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function CatalogCardPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;

  const rookieRaw = first(params.rookie);
  const printRunRaw = first(params.print_run);

  const card = {
    external_id: (first(params.external_id) || first(params.externalId)) || "",
    data_source: (first(params.data_source) || first(params.dataSource)) || "",
    name: first(params.name) || "Unknown Collectible",
    set_name: (first(params.set_name) || first(params.setName)) || null,
    card_number: (first(params.card_number) || first(params.cardNumber)) || null,
    image_url: (first(params.image_url) || first(params.imageUrl)) || null,
    category: first(params.category) || null,
    rarity: first(params.rarity) || null,
    edition: first(params.edition) || null,
    finish: first(params.finish) || null,
    year: first(params.year) || null,
    manufacturer: first(params.manufacturer) || null,
    release_name: first(params.release_name) || null,
    parallel_name: first(params.parallel_name) || null,
    sport: first(params.sport) || null,
    print_run:
      printRunRaw && Number.isFinite(Number(printRunRaw))
        ? Number(printRunRaw)
        : null,
    rookie:
      rookieRaw === "true"
        ? true
        : rookieRaw === "false"
          ? false
          : null,
    language: first(params.language) || null,
    canonical_name: (first(params.canonical_name) || first(params.canonicalName)) || null,
    set_id: (first(params.set_id) || first(params.setId)) || null,
    variant: first(params.variant) || null,
  };

  return <CatalogCardClient card={card} />;
}
