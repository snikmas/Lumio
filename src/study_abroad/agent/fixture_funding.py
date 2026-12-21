"""First-year examples from a programme's own conditional tuition tier."""

from study_abroad.agent.discovery_intent import StudyGoal
from study_abroad.domain.catalogue_views import TuitionWaiverView


def _amount(low: int, high: int) -> str:
    return f"{low:,}" if low == high else f"{low:,}–{high:,}"


def funding_example(
    offer: TuitionWaiverView, goal: StudyGoal, as_of: str, english: bool
) -> tuple[int | None, list[str]]:
    fees = offer["fees"]
    tuition = offer["annual_tuition_cny"]
    award = offer["award"] if english else offer["award_zh"]
    insurance = fees["annual_insurance_cny"]
    monthly = fees.get("monthly_room_cny")
    annual = fees.get("annual_triple_room_cny")
    room = [12 * amount for amount in monthly] if monthly else [annual] if annual else []
    direct_fee = fees["self_funded_application_cny"]
    award_fee = fees["application_cny"]
    lines: list[str] = []
    self_funded_low = None
    if room and insurance:
        low, high = min(room) + min(insurance), max(room) + max(insurance)
        self_funded_low = low + tuition + direct_fee
        direct = _amount(self_funded_low, high + tuition + direct_fee)
        award_cost = _amount(low + award_fee, high + award_fee)
        if english:
            basis = "12 months’ rent assumed" if monthly else "triple room"
            lines.append(
                f"Year 1 · CNY {direct} self-funded, including {tuition:,} tuition ({basis})."
            )
        else:
            basis = "假设住宿 12 个月" if monthly else "三人间"
            lines.append(f"自费首年 {direct} 元，含学费 {tuition:,} 元（{basis}）。")
        if isinstance(goal.budget, int) and (gap := self_funded_low - goal.budget) > 0:
            lines.append(
                f"Even this lower estimate exceeds your budget by CNY {gap:,}."
                if english
                else f"按此方案的低值估算，仍超出预算 {gap:,} 元。"
            )
        if goal.funding:
            lines.append(
                f"If awarded [{award}]({offer['award_url']}), "
                f"CNY {award_cost} after the tuition waiver."
                if english
                else f"若获得[{award}]({offer['award_url']})，免学费后仍需 {award_cost} 元。"
            )
    if goal.funding or not (room and insurance):
        lines.append(offer["terms"] if english else offer["terms_zh"])
    dates = []
    if goal.funding:
        dates.append(("Award deadline " if english else "奖学金截止 ") + offer["award_close"])
    dates.append(("Admission deadline " if english else "入学申请截止 ") + offer["admission_close"])
    dates.append(offer["time_zone"] or ("check time zone" if english else "时区待核实"))
    lines.append(" · ".join(dates))
    upcoming = next((day for day in offer["admission_batches"] if day >= as_of), None)
    if upcoming:
        lines.append(("Next listed batch " if english else "下一批次 ") + upcoming)
    lines.append(offer["next_check"] if english else offer["next_check_zh"])
    return self_funded_low, lines


def funding_decision(goal: StudyGoal, estimates: list[int | None], english: bool) -> str:
    budget = goal.budget
    if budget == "full":
        return (
            "The awards shown here waive tuition only. You still need funding for housing, "
            "food, insurance and travel."
            if english
            else "这里列出的奖学金只免学费。住宿、餐费、保险和交通费仍需另找资助。"
        )
    if (
        isinstance(budget, int)
        and estimates
        and all(low is not None and low > budget for low in estimates)
    ):
        decision = (
            "Every self-funded first-year estimate below is over budget before food."
            if english
            else "以下方案自费读第一年，即使不算餐费也都超出预算。"
        )
        if goal.funding:
            decision += (
                " Even with a tuition waiver, you still need to check living and travel costs."
                if english
                else "即使免学费，也要核实生活费和交通费后才能判断能否负担。"
            )
        return decision
    return (
        "These listings include published fees for international applicants."
        if english
        else "以下项目列出了国际学生的费用。"
    )
