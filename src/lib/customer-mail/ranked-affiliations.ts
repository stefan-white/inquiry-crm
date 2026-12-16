import { z } from "zod";

export const rankedKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
export const rankedSource = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password;
});
export const rankedRelation = z.enum(["parent", "listed_company", "joint_venture"]);

const affiliation = z.object({
  buyerKey: rankedKey,
  unitKey: rankedKey,
  groupKey: rankedKey,
  relation: rankedRelation,
  source: rankedSource,
  reviewedOn: z.iso.date(),
  validFrom: z.iso.date(),
  validUntil: z.iso.date().nullable(),
}).strict().refine(record => !record.validUntil || record.validUntil > record.validFrom);

export const rankedAffiliationLedger = z.object({ version: z.literal(1), affiliations: z.array(affiliation).max(5000) }).strict();

type Affiliation = z.infer<typeof affiliation>;

export function affiliationOn(records: Affiliation[] | undefined, day: string) {
  if (!records?.length) return { status: "unrecorded" } as const;
  const active = records.filter(record => record.validFrom <= day && (!record.validUntil || day < record.validUntil));
  if (!active.length) return { status: "outside_period" } as const;
  const identities = new Set(active.map(record => JSON.stringify([record.groupKey, record.unitKey, record.relation])));
  if (identities.size !== 1) return { status: "conflict" } as const;
  const record = active.sort((first, second) => second.reviewedOn.localeCompare(first.reviewedOn) ||
    first.source.localeCompare(second.source))[0];
  return { status: "verified", record } as const;
}
