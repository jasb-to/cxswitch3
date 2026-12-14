interface Props { state:string; activePositions:number; lastCron:string; }
export default function JarvisSphere({state,activePositions,lastCron}:Props) {
 return <div className="jarvis-sphere-wrap" aria-label={`Jarvis core status ${state}, ${activePositions} active positions`}>
  <div className="jarvis-sphere-halo"/>
  <div className="jarvis-dot-orbit jarvis-dot-orbit-outer" aria-hidden="true">
   {Array.from({length:36},(_,i)=><i key={i} style={{transform:`rotate(${i*10}deg) translateY(-112px)`,opacity:.35+(i%5)*.13}}/>)}
  </div>
  <div className="jarvis-dot-orbit jarvis-dot-orbit-inner" aria-hidden="true">
   {Array.from({length:24},(_,i)=><i key={i} style={{transform:`rotate(${i*15}deg) translateY(-83px)`,opacity:.28+(i%4)*.16}}/>)}
  </div>
  <div className="jarvis-sphere">
   <div className="jarvis-sphere-core"><span/><span/><span/></div>
  </div>
  <div className="jarvis-sphere-caption">J.A.R.V.I.S. · {state} · CRON {lastCron}</div>
 </div>;
}