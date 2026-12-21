export function LevelMeter({
  level,
  test,
  label = 'Microphone level',
}: {
  level: number | null
  test: string
  label?: string
}) {
  const bars = 16
  const lit = level === null ? 0 : Math.round(level * bars)
  return (
    <span
      className={`ls-meter${level === null ? ' off' : ''}`}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round((level ?? 0) * 100)}
      aria-label={label}
      title={level === null ? 'No level available' : label}
      data-test={test}
    >
      {Array.from({ length: bars }, (_, i) => (
        <span key={i} className={i < lit ? (i >= bars - 3 ? 'on hot' : 'on') : ''} />
      ))}
    </span>
  )
}
