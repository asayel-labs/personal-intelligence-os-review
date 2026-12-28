import { ADVISORS, type AdvisorRole } from "./protocol.ts";
import { haltReason, nextAction, type HaltReason, type ProposalLite, type SessionLite, type TurnLite } from "./plan.ts";

/**
 * What the Council Room shows, derived only from what is stored (pure, unit-tested). The scene
 * never invents progress: a seat is "done" only when its turn is stored ok, a thread exists only
 * for a stored review, and the centre paper lights only for a stored, valid synthesis.
 */
export type SeatKey = AdvisorRole | "chair";
/** `thinking` is never stored: the client sets it while a request for that seat is in flight. */
export type SeatState = "absent" | "waiting" | "done" | "failed" | "redacted";
export type CentreState = "blank" | "framed" | "mapped" | "synthesized" | "failed" | "approved" | "rejected" | "removed";

export type RoomSeat = { role: SeatKey; state: SeatState; reviewed: SeatState | null };
export type RoomThread = { from: AdvisorRole; to: AdvisorRole; response: "concede" | "rebut" };
export type RoomState = {
  mode: "full" | "light";
  seats: RoomSeat[];
  /** Seats the next request would work on (lit as "thinking" only while it runs). */
  next: SeatKey[];
  nextKind: ReturnType<typeof nextAction>["kind"];
  evidence: number;
  threads: RoomThread[];
  map: { agreements: number; disagreements: number } | null;
  centre: CentreState;
  halted: HaltReason | null;
};

export type ReviewLite = { advisor: AdvisorRole; towards: AdvisorRole | null; response: "concede" | "rebut" };

export function roomOf(
  session: SessionLite,
  turns: TurnLite[],
  proposal: ProposalLite,
  extra: { evidence: number; reviews: ReviewLite[]; map: { agreements: number; disagreements: number } | null; decided: "approved" | "rejected" | null },
): RoomState {
  const seated = session.advisors ?? ADVISORS;
  const action = nextAction(session, turns, proposal);
  const state = (step: number, advisor: string): SeatState | null => {
    const mine = turns.filter((t) => t.step === step && t.advisor === advisor);
    if (mine.some((t) => t.state === "ok")) return "done";
    if (mine.some((t) => t.state === "redacted")) return "redacted";
    if (mine.some((t) => t.state === "failed")) return "failed";
    return null;
  };
  const seats: RoomSeat[] = ADVISORS.map((role) => {
    if (!seated.includes(role)) return { role, state: "absent", reviewed: null };
    return { role, state: state(2, role) ?? "waiting", reviewed: session.crossReview === false ? null : state(3, role) };
  });
  seats.push({ role: "chair", state: state(5, "chair") ?? "waiting", reviewed: null });

  const next: SeatKey[] =
    action.kind === "assess" || action.kind === "review" ? action.advisors : action.kind === "synthesize" ? ["chair"] : [];

  const synth = state(5, "chair");
  let centre: CentreState = session.frame ? "framed" : "blank";
  if (extra.map) centre = "mapped";
  if (synth === "done") centre = "synthesized";
  if (synth === "failed" || synth === "redacted") centre = "failed";
  if (proposal?.redacted) centre = "removed";
  if (extra.decided) centre = extra.decided;

  return {
    mode: session.crossReview === false ? "light" : "full",
    seats,
    next,
    nextKind: action.kind,
    evidence: extra.evidence,
    threads: extra.reviews.filter((r): r is ReviewLite & { towards: AdvisorRole } => r.towards !== null).map((r) => ({ from: r.advisor, to: r.towards, response: r.response })),
    map: extra.map,
    centre,
    halted: action.kind === "halt" ? action.reason : session.status === "aborted" ? haltReason(turns, proposal) : null,
  };
}
