interface Props { state:string; activePositions:number; lastCron:string; }
export default function JarvisSphere({state,activePositions,lastCron}:Props) {
 return <div className="jarvis-sphere-wrap" aria-label={`Jarvis core status ${state}, ${activePositions} active positions`}>
  <div className="jarvis-sphere-halo"/><div className="jarvis-orbit"/>
  <div className="jarvis-sphere"><div className="jarvis-sphere-core"/></div>
  <div className="jarvis-sphere-caption">J.A.R.V.I.S. · {state} · CRON {lastCron}</div>
 </div>;
}