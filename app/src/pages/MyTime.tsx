import { useState } from "react";
import { useAuth } from "../lib/auth";
import { getSummary, getTimesheet } from "../lib/api";
import { monthRange, todayIn } from "../lib/format";
import { Async, MonthNav, useLoad } from "../components/ui";
import { DayDetail, DayTable, SummaryStats } from "../components/Timesheet";
import type { DayData } from "../lib/types";

export default function MyTime() {
  const { profile } = useAuth();
  const tz = profile!.time_zone;
  const [month, setMonth] = useState(todayIn(tz).slice(0, 7));
  const [open, setOpen] = useState<DayData | null>(null);
  const { from, to } = monthRange(month);
  const state = useLoad(async () => {
    const [days, sum] = await Promise.all([getTimesheet(from, to, profile!.id), getSummary(from, to, profile!.id)]);
    return { days, sum: sum[0]?.data };
  }, [from, to, profile!.id]);
  return <>
    <div className="pagehead"><h1>Mes heures</h1><MonthNav month={month} onChange={setMonth} /></div>
    <Async state={state}>{d => <>
      <SummaryStats s={d.sum} />
      <section className="card"><p className="muted small">Touchez un jour pour voir vos pointages et demander une correction.</p>
        <DayTable days={d.days} onOpen={setOpen} /></section>
    </>}</Async>
    <DayDetail day={open} tz={tz} self canDecide={false} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); state.reload(); }} />
  </>;
}
