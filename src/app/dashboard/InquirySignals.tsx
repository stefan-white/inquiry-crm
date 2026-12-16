import { CalendarOutlined, BarChartOutlined, LineChartOutlined, FundOutlined } from "./WorkspaceIcons";
import s from "./signals.module.css";

type Day = {day:string; count:number};
const sum = (days:Day[]) => days.reduce((total, day)=>total+day.count,0);
function Spark({values,bars=false}:{values:number[];bars?:boolean}) {
  const peak=Math.max(1,...values);
  const width=108/values.length;
  const points=values.map((v,i)=>[i*width+width/2,35-31*v/peak]);
  return <svg className={s.spark} viewBox="0 0 108 40" aria-hidden="true">
    {bars ? points.map(([x,y],i)=><rect key={i} x={x-width*.32} y={y} width={width*.64} height={Math.max(2,37-y)} rx="1.8"
      fill={i===values.length-1?"var(--crm-accent)":"currentColor"} opacity={values[i]?1:.22} />) : <>
      <polygon points={[[points[0][0],39],...points,[points.at(-1)![0],39]].join(" ")} fill="currentColor" opacity=".09" />
      <polyline points={points.join(" ")} fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={points.at(-1)![0]} cy={points.at(-1)![1]} r="3" fill="var(--crm-accent)" />
    </>}
  </svg>;
}
export default function InquirySignals({days,selected,today,year,channel}:{days:Day[];selected:string;today:string;year:string|null;channel:string}) {
  const through=days.filter(d=>d.day<=selected);
  const active=through.at(-1);
  if (!active) return null;
  const range=(n:number)=>through.slice(-n);
  const period=(n:number)=> {
    const recent=range(n);
    const previous=through.slice(-2*n,-n);
    const diff=sum(recent)-sum(previous);
    const caption=previous.length===n ? (diff===0?"与上期持平":"较上期 "+(diff>0?"+":"")+diff+" 条") : "截至所选日";
    return {recent,caption};
  };
  const week=period(7),month=period(30);
  const months=Object.values(days.reduce<Record<string,number>>((a,d)=>{const k=d.day.slice(0,7);a[k]=(a[k]??0)+d.count;return a;},{}));
  const cards=[
    {name:(today===selected?"今日":"当日")+(channel==="platform"?"平台询盘":"直接询盘"),value:active.count,icon:<CalendarOutlined/>,hint:selected.replaceAll("-"," / "),chart:null},
    {name:"近 "+week.recent.length+" 天",value:sum(week.recent),icon:<BarChartOutlined/>,hint:week.caption,chart:<Spark values={week.recent.map(d=>d.count)} bars/>},
    {name:"近 "+month.recent.length+" 天",value:sum(month.recent),icon:<LineChartOutlined/>,hint:month.caption,chart:<Spark values={month.recent.map(d=>d.count)}/>},
    {name:year?year+" 年累计":"近一年累计",value:sum(days),icon:<FundOutlined/>,hint:days.filter(d=>d.count>0).length+" 个有询盘日",chart:<Spark values={months} bars/>},
  ];
  return <div className={s.signals} role="group" aria-label="当前来源询盘概览">
    {cards.map(({name,value,icon,hint,chart},i)=><div key={i} className={s.stat}>
      <div className={s.label}>{icon}{name}</div>
      <strong>{value.toLocaleString("zh-CN")}</strong><span className={s.unit}>条</span>
      <p>{hint}</p>{chart}
      {i===0 && <a className={s.jump} href="#inquiry-details" aria-label="查看当日询盘明细"><span>明细</span> ↓</a>}
    </div>)}
  </div>;
}
