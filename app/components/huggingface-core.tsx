interface Props { activePositions: number; lastCron: string; }

export default function HuggingFaceCore({ activePositions, lastCron }: Props) {
  const particles = Array.from({ length: 42 }, (_, i) => ({
    angle: (i * 137.508) % 360,
    radius: i % 3 === 0 ? 91 + (i % 5) * 3 : 67 + (i % 7) * 3,
    duration: 7 + (i % 11) * 1.7,
    delay: -((i * 1.73) % 19),
    size: i % 9 === 0 ? 4 : i % 4 === 0 ? 3 : 2,
    opacity: 0.32 + ((i * 7) % 65) / 100,
  }));

  return (
    <div className="jarvis-sphere-wrap" aria-label={`Hugging Face intelligence validation mode, ${activePositions} active positions`}>
      <div className="jarvis-sphere-halo" />
      <div className="jarvis-particle-field" aria-hidden="true">
        {particles.map((p, i) => (
          <i key={i} style={{
            ["--angle" as any]: `${p.angle}deg`,
            ["--radius" as any]: `-${p.radius}px`,
            ["--duration" as any]: `${p.duration}s`,
            ["--delay" as any]: `${p.delay}s`,
            ["--dot-size" as any]: `${p.size}px`,
            ["--dot-opacity" as any]: p.opacity,
          }} />
        ))}
      </div>
      <div className="jarvis-sphere">
        <div className="jarvis-sphere-core"><span /><span /><span /></div>
      </div>
      <div className="jarvis-sphere-caption">HF CHRONOS-3 · VALIDATION MODE · CRON {lastCron}</div>
    </div>
  );
}
