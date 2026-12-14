/**
 * The rubber PAID stamp. Drawn as SVG with a turbulence displacement so the
 * ink edge is uneven, the way a real stamp never prints perfectly.
 */
export function Stamp({ date, ledger, landing }: { date?: string; ledger?: number; landing?: boolean }) {
  const id = "ink";
  return (
    <div className={`stamp${landing ? " landing" : ""}`} role="img" aria-label={`Paid${date ? ` on ${date}` : ""}`}>
      <svg viewBox="0 0 280 132" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <filter id={`${id}-rough`} x="-5%" y="-5%" width="110%" height="110%">
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="noise" />
            <feDisplacementMap in="SourceGraphic" in2="noise" scale="1.5" xChannelSelector="R" yChannelSelector="G" />
          </filter>
          <filter id={id} x="-5%" y="-5%" width="110%" height="110%">
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="noise" />
            <feDisplacementMap in="SourceGraphic" in2="noise" scale="3" xChannelSelector="R" yChannelSelector="G" result="rough" />
            <feTurbulence type="fractalNoise" baseFrequency="0.08" numOctaves="2" seed="3" result="blot" />
            <feColorMatrix in="blot" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.2 1.6" result="mask" />
            <feComposite in="rough" in2="mask" operator="in" />
          </filter>
        </defs>
        <g filter={`url(#${id})`} fill="none" stroke="#b3261e">
          <rect x="6" y="6" width="268" height="120" rx="10" strokeWidth="6" />
          <rect x="16" y="16" width="248" height="100" rx="6" strokeWidth="2" />
          <text
            x="140"
            y="80"
            textAnchor="middle"
            fill="#b3261e"
            stroke="none"
            fontFamily="Schibsted Grotesk, sans-serif"
            fontWeight="900"
            fontSize="62"
            letterSpacing="6"
          >
            PAID
          </text>
        </g>
        <g filter={`url(#${id}-rough)`}>
          {(date || ledger) && (
            <text
              x="140"
              y="104"
              textAnchor="middle"
              fill="#b3261e"
              stroke="none"
              fontFamily="JetBrains Mono, monospace"
              fontWeight="700"
              fontSize="13"
            >
              {[date, ledger ? `LEDGER ${ledger}` : null].filter(Boolean).join("   ")}
            </text>
          )}
        </g>
      </svg>
    </div>
  );
}
