import type { leadDetails, Signal } from "./classify";
import type { AuthorProof, Organization } from "./identity";
import type { BusinessConclusion, Passage } from "./project";

export type ReviewBox = { id: string; uid: string; email: string; generation: number };

export type SourceRef = { source: "inbox" | "archive" | "event"; id: string; box: string; href?: string };

export type Proof = { at: string; refs: SourceRef[] };

export type Finding = { value: string; basis: string; proofs: Proof[] };

export type Field = "company" | "contact" | "country" | "equipment" | "summary" | "follow" | "deal";

export type FileValues = {
  id: string;
  owner: string | null;
  company: string | null;
  contact: string | null;
  country: string | null;
  equipment: string | null;
  follow: string | null;
  deal: string;
  summary: string | null;
};

type Assignment = "forward" | "takeover" | "conflict" | "missed" | "uncertain" | "history";

export type ReviewRow = {
  key: string;
  peers: string[];
  last: string;
  messages: number;
  files: FileValues[];
  assignment: Assignment;
  lanes: string[];
  ownerId: string | null;
  high: boolean;
  basis: string;
  missedThreads: { request: string; proof: Proof }[];
  evidence: { label: string; proof: Proof }[];
  fields: Partial<Record<Field, Finding>>;
  companyVerified: boolean;
};

export type ArchiveReview = "companyPending" | "ambiguous";

export type CustomerListFilters = {
  review?: string;
  country?: string;
  q?: string;
  handler?: string;
  follow?: string;
  deal?: string;
  view?: string;
  sort?: string;
  page?: string;
  rankMode?: string;
  rankGroup?: string;
  rankMarket?: string;
};
export type FollowGroup = import("../customers/service").FollowupStatus | "全部";
export type HandlerCount = { key: string; name: string; counts: Record<FollowGroup, number> };

export type UnifiedCustomerListItem = {
  country: string | null;
  key: string;
  sale?: import("./reviewed-sales").VerifiedSale;
  kind: "mail" | "crm";
  title: string;
  companyPending: boolean;
  ambiguous: boolean;
  contact: string | null;
  email: string | null;
  need: string | null;
  handler: string;
  handlerKey: string | null;
  handlerName: string | null;
  historical: string[];
  progress: string;
  commercial: string;
  nextAction: string | null;
  manualPlan?: string | null;
  appointmentAt?: string | null;
  latestAt: string | null;
  messageCount: number;
};

export type UnifiedCustomerPage = {
  markets: import("../customers/markets").MarketCount[];
  country: string;
  rows: UnifiedCustomerListItem[];
  board: boolean;
  reconciled: { slug: string; title: string; label: string; verdict: string }[];
  wonCount: number;
  allCount: number;
  review: ArchiveReview | "";
  reviewCounts: Record<ArchiveReview, number>;
  wonOnly: boolean;
  total: number;
  page: number;
  pages: number;
  q: string;
  handler: string;
  follow: FollowGroup;
  sort: "asc" | "desc";
  counts: Record<FollowGroup, number>;
  handlers: HandlerCount[];
};

export type Original = {
  id: string;
  box: string;
  mid: string;
  sender: string;
  name?: string | null;
  to: unknown;
  cc?: unknown;
  kind: string;
  subject: string | null;
  text: string | null;
  html: string | null;
  at: Date;
  deliveredAt?: Date | null;
  triage?: string;
  triagePeer?: string;
  spam?: number;
  fileId?: string | null;
};

export type MailSource = "inbox" | "archive";

export type Piece = {
  signal: Signal | null;
  author: AuthorProof | null;
  proof: Proof;
  businessReceivedAt?: string;
  label: string;
  humanHandoff?: boolean;
  buyerRequest?: string;
  outgoing?: string;
  topic?: string;
};

export interface Dossier {
  organization: Organization;
  business: BusinessConclusion;
  peers: string[];
  contacts: string[];
  missing: string[];
  updated: string;
  hasBusiness: boolean;
  messages: number;
  copies: number;
  sample: Passage[];
  latest: string;
  intake: ReturnType<typeof leadDetails>;
  baseline: boolean;
  stage: string;
  commercial: string;
}
