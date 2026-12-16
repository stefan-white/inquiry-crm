import { z } from "zod";
import { shanghaiDay } from "./inquiry-calendar";

const dayMs = 86_400_000;
const workTime = z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/);
const intervals = z.array(z.tuple([workTime, workTime])).max(8).refine(values =>
  values.every(([start, end], index) => start < end && (index === 0 || values[index - 1][1] <= start)),
);
const weekday = z.enum(["1", "2", "3", "4", "5", "6", "7"]);
const workCalendar = z.object({
  week: z.partialRecord(weekday, intervals).refine(week => Object.values(week).some(values => values?.length)),
  exceptions: z.record(z.iso.date(), intervals).default({}),
}).strict();
type WorkCalendar = z.infer<typeof workCalendar>;

export function responseWorkCalendar(value?: string): WorkCalendar | null {
  if (!value) return null;
  try {
    const parsed = workCalendar.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function instant(day: string, time: string) {
  const midnight = new Date(`${day}T00:00:00+08:00`);
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(+midnight + (hours * 60 + minutes) * 60_000);
}

export function responseTiming(received: Date, customer: Date | null, calendar: WorkCalendar | null) {
  const deadline = new Date(+received + dayMs);
  let workReminder: Date | null = null;
  if (calendar) {
    const initialDay = shanghaiDay(deadline);
    for (let offset = 0; offset <= 365 && !workReminder; offset++) {
      const date = new Date(+instant(initialDay, "00:00") + offset * dayMs);
      const day = shanghaiDay(date);
      const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() || 7).toString() as keyof WorkCalendar["week"];
      const hours = calendar.exceptions[day] ?? calendar.week[weekday] ?? [];
      for (const [start, end] of hours) {
        if (+deadline >= +instant(day, end)) continue;
        workReminder = new Date(Math.max(+deadline, +instant(day, start)));
        break;
      }
    }
  }
  const priorityCustomer = customer !== null && +customer < +(workReminder ?? deadline);
  return {
    deadline, workReminder, priorityCustomer,
    remindAt: priorityCustomer ? customer : workReminder,
  };
}
