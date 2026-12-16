"""Optional offline models of selected CRM decisions. Run with z3-solver installed."""
from math import floor

from z3 import And, Bool, BoolVal, Consts, EnumSort, If, Implies, Int, Ints, Not, Or, Solver, get_version_string, sat, unsat


def prove(name, assumptions, conclusion):
    solver = Solver()
    solver.add(*assumptions)
    if solver.check() != sat:
        raise AssertionError(f"{name}: premises are not satisfiable")
    solver.add(Not(conclusion))
    result = solver.check()
    if result != unsat:
        raise AssertionError(f"{name}: {solver.model() if result == sat else result}")
    print("UNSAT", name)


def counterexample(name, condition, observations):
    solver = Solver()
    solver.add(condition)
    if solver.check() != sat:
        raise AssertionError(f"{name}: expected a witness")
    model = solver.model()
    values = [f"{label}={model.eval(value, model_completion=True)}" for label, value in observations.items()]
    print("SAT", name, ", ".join(values))


def pagination():
    limit = 2**31 - 1
    requested = Int("requested_page")
    # pageSize has exactly 100 normalized values. requested_page stays symbolic.
    # Division in TypeScript uses binary64. Compare the floor with exact integer
    # division over the entire divisor domain before using the cap in the proof.
    claims = []
    for size in range(1, 101):
        cap = floor(float(limit) / size) + 1
        if cap != limit // size + 1:
            raise AssertionError(f"binary64 page cap differs for size {size}")
        page = If(requested < cap, requested, cap)
        skip = (page - 1) * size
        claims.append(And(page >= 1, page <= requested, skip >= 0, skip <= limit,
                          Implies(requested > page, skip + size > limit)))
    prove("page offset bounds and maximal cap for every size", [requested >= 1], And(*claims))


def triage_window():
    row_id, inbox, archive, other, timestamp, since, later = Ints("row_id inbox archive other timestamp since later")
    inbox_row, routine = Bool("inbox_row"), Bool("routine")
    domain = [row_id >= 1, inbox >= 0, archive >= 0, other >= 0]

    def eligible(inbox_mark, archive_mark, start):
        return Or(timestamp >= start, And(routine, inbox_row, row_id > inbox_mark),
                  And(routine, Not(inbox_row), row_id > archive_mark))

    original = eligible(inbox, archive, since)
    own_mark = If(inbox_row, inbox, archive)
    prove("an unrelated source watermark cannot change eligibility", domain,
          original == If(inbox_row, eligible(inbox, other, since), eligible(other, archive, since)))
    prove("advancing the date cannot lose a new source ID during routine collection",
          domain + [routine, row_id > own_mark, later >= since], And(original, eligible(inbox, archive, later)))
    prove("admission below the date threshold requires a strictly new ID on the matching source",
          domain + [timestamp < since], original == And(routine, row_id > own_mark))
    counterexample("a single shared maximum watermark can miss a late inbox original",
                   And(*domain, routine, inbox_row, timestamp < since, original,
                       Not(eligible(If(inbox > archive, inbox, archive), If(inbox > archive, inbox, archive), since))),
                   dict(id=row_id, inbox=inbox, archive=archive, at=timestamp, since=since))


def review_views():
    Manual, (none, include, exclude) = EnumSort("Manual", ["unreviewed", "include", "exclude"])
    Verdict, (absent, inquiry, uncertain, negative) = EnumSort("Verdict", ["absent", "inquiry", "uncertain", "negative"])
    View, (all_rows, daily, followup) = EnumSort("View", ["all", "daily", "followup"])
    m, = Consts("manual", Manual)
    v, = Consts("verdict", Verdict)
    view, = Consts("view", View)
    channel_matches = Bool("uncertain_channel_matches_or_unspecified")
    # The filter sees existing decisions only; then mergeReviews handles manual
    # includes independently and only indexes AI decisions without a manual seal.
    visible = And(v != absent, Or(view == all_rows, If(m != none, m == include,
                  Or(v == inquiry, And(view == followup, v == uncertain, channel_matches)))))
    preselected = Or(view == all_rows, m == include, v == inquiry, And(view == followup, v == uncertain))
    prove("SQL verdict/explicit-seal prefilter retains every required row", [], Implies(visible, preselected))
    counted = Or(m == include, And(visible, m == none, v == inquiry))
    unresolved = And(visible, m == none, v == uncertain)
    prove("prefiltering preserves the contribution to included keys for every view", [],
          counted == If(m == none, v == inquiry, m == include))
    prove("only unreviewed uncertain decisions survive into the uncertainty queue", [],
          unresolved == And(Or(view == all_rows, And(view == followup, channel_matches)), m == none, v == uncertain))
    prove("counted and unresolved are mutually exclusive for one seal", [], Not(And(counted, unresolved)))


def physical_fields():
    is_form, platform, forwarded_signal, forwarded_subject, other_form, relay_author = [
        Bool(key) for key in ["form_author", "platform", "forward_signal", "forward_subject", "other_form", "relay_author"]]
    # Fix one projected row. other_form means some other row for this source ID selected the body.
    selected = Or(And(is_form, Not(forwarded_signal)), other_form)
    form = And(is_form, Not(platform))
    relay = Or(relay_author, forwarded_signal, And(form, forwarded_subject))
    uses_body = And(form, Not(relay))
    prove("every body-consuming row selects both original-message fields", [], Implies(uses_body, selected))


def first_review():
    # Focus on an arbitrary (owner, seal). A serial commit for another key, a
    # rejected attempt, and a failed write have no effect on its persisted row.
    present, action, first_action = Bool("present"), Bool("saved_action"), Bool("first_action")
    count, note, first_note, proposed_note = Ints("count saved_note first_note proposed_note")
    eligible, proposed_action = Bool("eligible_to_commit"), Bool("proposed_action")
    def transition(p, a, n, permitted, request_action, request_note):
        wrote = And(permitted, Not(p))
        return (Or(p, wrote), If(wrote, request_action, a), If(wrote, request_note, n), wrote)

    new_present, new_action, new_note, wrote = transition(present, action, note, eligible, proposed_action, proposed_note)

    def invariant(p, a, n, c, fa, fn):
        return Or(And(Not(p), c == 0), And(p, c == 1, a == fa, n == fn))

    prove("first-review induction base", [],
          invariant(BoolVal(False), action, note, 0, first_action, first_note))
    # Ghost count and first receipt summarize the history of successful commits.
    first_commit = And(wrote, count == 0)
    prove("first-review induction step",
          [invariant(present, action, note, count, first_action, first_note)],
          invariant(new_present, new_action, new_note,
                    count + If(wrote, 1, 0), If(first_commit, proposed_action, first_action),
                    If(first_commit, proposed_note, first_note)))
    prove("after a winner, a replay cannot commit", [present], Not(wrote))
    # Two eligible requests run to completion in either order on an empty key.
    def winner(earlier, later):
        after_first = transition(False, action, note, True, earlier, 0)
        return transition(*after_first[:3], True, later, 0)[1]

    a, b = Bool("request_a"), Bool("request_b")
    winner_ab, winner_ba = winner(a, b), winner(b, a)
    counterexample("the winning action need not be independent of scheduling",
                   winner_ab != winner_ba, dict(a=a, b=b, first_AB=winner_ab, first_BA=winner_ba))


if __name__ == "__main__":
    print("Z3", get_version_string())
    pagination()
    triage_window()
    review_views()
    first_review()
    physical_fields()
