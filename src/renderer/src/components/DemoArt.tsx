import { useId } from 'react'

// All paint servers belong to one instance, including when both preview
// formats and the camera selector are mounted at the same time.
export function DemoHost() {
  const id = useId()
  const paint = (name: string) => 'url(#' + id + name + ')'
  const mint = '#7cfff2',
    coral = '#ff987c'
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      width="100%"
      height="100%"
      viewBox="0 0 960 540"
      preserveAspectRatio="xMidYMid slice"
      style={{ display: 'block' }}
    >
      <defs>
        <linearGradient id={id + 'room'}>
          <stop stopColor="#0d3641" />
          <stop offset=".5" stopColor="#101221" />
          <stop offset="1" stopColor="#3b1e33" />
        </linearGradient>
        <radialGradient id={id + 'sea'}>
          <stop stopColor="#10e6cd" stopOpacity=".73" />
          <stop offset="1" stopColor="#17dcc7" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={id + 'sun'}>
          <stop stopColor="#ff684e" stopOpacity=".75" />
          <stop offset="1" stopColor="#ff5c51" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + 'edge'}>
          <stop stopColor={mint} />
          <stop offset=".4" stopColor="#315467" />
          <stop offset=".63" stopColor="#57384a" />
          <stop offset="1" stopColor={coral} />
        </linearGradient>
        <linearGradient id={id + 'jacket'}>
          <stop stopColor="#1c676f" />
          <stop offset=".18" stopColor="#223854" />
          <stop offset=".62" stopColor="#24283e" />
          <stop offset=".92" stopColor="#4a3348" />
          <stop offset="1" stopColor="#b45557" />
        </linearGradient>
        <linearGradient id={id + 'skin'}>
          <stop stopColor="#55d6c3" />
          <stop offset=".13" stopColor="#d18d6a" />
          <stop offset=".48" stopColor="#ffbd89" />
          <stop offset=".82" stopColor="#f08c62" />
          <stop offset="1" stopColor="#ff644a" />
        </linearGradient>
        <linearGradient id={id + 'hair'} x2=".8" y2="1">
          <stop stopColor="#684033" />
          <stop offset=".53" stopColor="#392325" />
          <stop offset="1" stopColor="#271d27" />
        </linearGradient>
        <linearGradient id={id + 'lens'} x2=".3" y2="1">
          <stop stopColor="#916675" stopOpacity=".35" />
          <stop offset="1" stopColor="#fce8bb" stopOpacity=".12" />
        </linearGradient>
        <linearGradient id={id + 'metal'}>
          <stop stopColor="#111320" />
          <stop offset=".23" stopColor="#4a5269" />
          <stop offset=".65" stopColor="#202538" />
          <stop offset="1" stopColor="#10131f" />
        </linearGradient>
        <pattern id={id + 'foam'} width="6" height="6" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1.25" fill="#121523" />
        </pattern>
      </defs>

      {/* Acoustic slats, practical lights and monitor speakers. */}
      <rect width="960" height="540" fill={paint('room')} />
      {Array.from({ length: 26 }, (_, i) => (
        <rect key={i} x={179 + 24 * i} width="12" height="540" fill="#080f21" opacity=".5" />
      ))}
      <circle cx="291" cy="226" r="323" fill={paint('sea')} />
      <circle cx="684" cy="237" r="312" fill={paint('sun')} />
      <path d="M253 356V100L404 12M699 356V100L548 12" fill="none" stroke={paint('edge')} strokeWidth="7" strokeLinecap="round" />
      <g fill="#0b1422">
        <path d="M0 55h160v12H0zm0 150h160v12H0zm0 211h960v124H0zM800 55h160v12H800zm0 150h160v12H800z" />
        <path d="M155 0h14v422h-14zm638 0h14v422h-14z" />
        <path fill="#102f39" d="M87 201C85 137 37 151 23 93q64-1 67 83c-2-75 40-67 48-88q23 72-40 105l-2 8" />
        <path d="M60 167h63l-9 38H69z" />
        <path d="M827 122h17v83h-17zm23-22h17v105h-17zm24 16h15v89h-15zM893 96l18-4 23 108-18 4z" />
        <path d="M856 110h5v61h-5zm33 7h-5v70h5zm24-10 3 13-13 3-3-13z" fill="#b46660" opacity=".55" />
      </g>
      {[0, 1].map((side) => (
        <g key={side} transform={side ? 'translate(820 245)' : 'translate(31 245)'}>
          <rect width="108" height="171" rx="8" fill="#101321" stroke={side ? '#643b48' : '#1f5359'} strokeWidth="3" />
          <circle cx="54" cy="39" r="21" fill="#231f30" />
          <circle cx="54" cy="39" r="10" fill="#0a1120" />
          <circle cx="54" cy="112" r="42" fill="#080f1c" stroke="#26293b" strokeWidth="4" />
          <circle cx="54" cy="112" r="29" fill="#202238" />
          <circle cx="54" cy="112" r="14" fill="#111323" />
          <circle cx="95" cy="158" r="2" fill={side ? coral : mint} />
        </g>
      ))}

      {/* Jacket and hood */}
      <path
        d="M209 551l17-67q8-30 47-49l80-39q-19-34 25-63l94-18 108 17q45 18 42 61l73 35q35 13 45 64l12 59"
        fill={paint('jacket')}
        stroke={paint('edge')}
        strokeWidth="7"
      />
      <path d="M368 365Q388 341 432 342h105q47 2 65 24l-49 90-36 84h-89z" fill="#10162a" />
      <path d="M424 293v69l-18 20q13 35 73 79 66-44 76-79l-21-19v-68" fill={paint('skin')} />
      <path d="M424 322q59 43 111-11v53q-56 53-112 14z" fill="#a34439" />
      <path d="M354 393q14-54 57-21l67 83-103-36m237-25q-23-56-67-18l-67 79 99-35" fill="#34405c" />
      <path d="M351 396l127 60 136-62-107 83-28 63-31-68z" fill="#171c32" />
      <path d="m349 391 96 53m166-51-96 52" stroke={paint('edge')} strokeWidth="4" fill="none" />
      <path d="M414 463l11 77m111-77-7 77" stroke="#a2afbf" strokeWidth="5" strokeLinecap="round" />
      <path d="m625 478 27 62h-59m84-49-25 49h32M304 455l-17 85h57" fill="#15192c" opacity=".55" />

      {/* Headband */}
      <path d="M343 232V171a137 137 0 0 1 274 0v61" fill="none" stroke={paint('edge')} strokeWidth="30" />
      <path d="M343 232V171a137 137 0 0 1 274 0v61" fill="none" stroke="#101527" strokeWidth="22" />
      <path d="M363 101c52-86 180-86 234 0" fill="none" stroke="#414159" strokeWidth="6" />
      <path d="M371 201C332 164 331 264 375 258M586 201c49-41 47 66 0 57" fill={paint('skin')} />
      <path d="M369 157Q367 63 480 62q107-3 111 99l-5 94q-6 69-87 96h-43q-80-31-84-101z" fill={paint('skin')} />
      <path d="M375 198q17-13 20-54 60 32 143-24 37 17 42 71l6-54-57-57-142 16z" fill="#973734" opacity=".35" />
      {/* Quiff */}
      <path
        d="M370 226q-15-47-10-88l-9 9q-3-46 34-65l-16-2q18-20 58-19l-15-16q39 10 92 3 41-6 53 24 48 9 44 66l-10-10q10 53-6 97l-13-34q5-37-29-82-78 48-150 19l-10 57z"
        fill={paint('hair')}
      />
      <path d="M368 124q-1-40 62-42l-12-10q58 3 101-10-19 30-88 33l20 7q-55-1-83 22" fill="#86503a" />
      <path
        d="M375 158q-11-34 17-49M560 81q32 14 29 59"
        fill="none"
        stroke={paint('edge')}
        strokeWidth="6"
        strokeLinecap="round"
      />
      <path d="M457 119q64-23 84-48-2 20-23 30l16-3q-24 17-77 21" fill="#271822" />
      {/* Brows and eyes */}
      <path d="M394 170q19-22 52-7m61 1q26-16 51 3" fill="none" stroke="#40232a" strokeWidth="10" strokeLinecap="round" />
      {[423, 532].map((x) => (
        <g key={x} transform={'translate(' + x + ' 210)'}>
          <path d="M-23 1q21-29 46-1Q1 19-23 1" fill="#fff3d9" />
          <circle cy="-1" r="11.5" fill="#303036" />
          <circle cy="-1" r="7" fill="#101525" />
          <circle cx="-4" cy="-5" r="3.6" fill="white" />
          <path d="M-23 0q20-25 46 0" stroke="#592e2c" fill="none" strokeWidth="4.5" strokeLinecap="round" />
        </g>
      ))}
      <path
        d="M478 207q-6 24-19 36 2 14 28 11l10-6"
        fill="#de7757"
        stroke="#a2473a"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M467 239q9-4 16 1" stroke="#ffd398" fill="none" strokeWidth="5" strokeLinecap="round" />
      {/* Glasses */}
      <path d="m373 189 15 3m77 8q12-8 26 0m72-8 23-5" stroke="#161923" strokeWidth="9" fill="none" />
      <path
        d="M382 195q2-12 15-12h53q15 0 14 15l-3 19q-4 20-37 20-34 0-38-25zm191 0q-2-12-15-12h-53q-15 0-14 15l3 19q4 20 37 20 34 0 38-25z"
        fill={paint('lens')}
        stroke="#171725"
        strokeWidth="8"
      />
      <path d="M386 205q-5-21 11-21h40m80 0h39q15 0 14 15" fill="none" stroke={paint('edge')} strokeWidth="3" />
      <path d="M394 201l12-11h13l-23 22zm111-6 5-5h13l-19 18z" fill="#edfffa" opacity=".38" />
      {/* Beard and smile */}
      <path
        d="M369 209q17 45 47 52l27 9q29-21 66-2l28-7q33-7 52-56v50q0 58-61 91-50 30-100-1-59-38-59-89z"
        fill={paint('hair')}
      />
      <path d="M378 249q8 48 59 85-54-24-59-85" fill="#239f9c" />
      <path d="M577 254q-12 51-53 78 54-23 53-78" fill="#d76043" />
      <path d="M436 276q41 16 84 0-6 33-43 33-26 0-41-33" fill="#201323" />
      <path d="M439 278q41 13 78 0l-7 11q-33 10-63-1z" fill="#fff4e1" />
      <path d="M462 301q18-8 33 0-12 11-33 0" fill="#ee7b6f" />
      <path d="M456 322q22 9 43 0" fill="none" stroke="#6b3f36" strokeWidth="6" strokeLinecap="round" />
      {[0, 1].map((side) => (
        <g key={side} transform={side ? 'translate(614 227) rotate(5)' : 'translate(346 227) rotate(-5)'}>
          <rect x="-26" y="-55" width="52" height="110" rx="21" fill="#121425" stroke={side ? coral : mint} strokeWidth="4" />
          <rect x="-17" y="-49" width="34" height="98" rx="14" fill={paint('metal')} />
          <rect x="-4" y="-25" width="8" height="50" rx="4" fill={side ? coral : mint} />
        </g>
      ))}

      {/* Suspended dynamic mic */}
      <path d="M-13 364l149 111 127-9 74-38" fill="none" stroke="#080f1d" strokeWidth="29" strokeLinejoin="round" />
      <path d="M-13 354l149 111 127-9 74-38" fill="none" stroke="#395263" strokeWidth="4" />
      <circle cx="137" cy="473" r="24" fill="#141b2a" stroke="#364055" strokeWidth="5" />
      <circle cx="137" cy="473" r="9" fill="#090d19" />
      <g transform="translate(358 405) rotate(29)">
        <rect x="-42" y="-84" width="84" height="149" rx="31" fill={paint('metal')} stroke="#0a111e" strokeWidth="6" />
        <rect x="-46" y="-98" width="92" height="87" rx="34" fill="#373c50" />
        <rect x="-46" y="-98" width="92" height="87" rx="34" fill={paint('foam')} />
        <path d="M-45-49q-8-51 49-49" fill="none" stroke={mint} strokeWidth="4" strokeLinecap="round" />
        <path d="M-42-9q43 11 84 0" fill="none" stroke="#74758a" strokeWidth="5" />
        <rect x="-19" y="12" width="38" height="6" rx="3" fill={mint} />
        <path d="M-54 15v20q0 49 56 49t54-50V15" fill="none" stroke="#0c101f" strokeWidth="13" strokeLinecap="round" />
        <circle cx="-49" cy="16" r="13" fill="#525870" />
        <circle cx="-49" cy="16" r="7" fill="#171b2c" />
      </g>
    </svg>
  )
}

export function DemoMic({ variant }: { variant: 'A' | 'B' }) {
  const id = useId()
  const dark = variant === 'A'
  const body = 'url(#' + id + 'body)'
  const mesh = 'url(#' + id + 'mesh)'
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      width="100%"
      height="100%"
      viewBox="0 0 140 140"
      style={{ display: 'block' }}
    >
      <defs>
        <linearGradient id={id + 'body'}>
          <stop stopColor={dark ? '#121b27' : '#978eaf'} />
          <stop offset=".18" stopColor={dark ? '#394f61' : '#eee6f8'} />
          <stop offset=".45" stopColor={dark ? '#283344' : '#fffdf3'} />
          <stop offset=".88" stopColor={dark ? '#101420' : '#b0a7bd'} />
          <stop offset="1" stopColor={dark ? '#607180' : '#ffd9ca'} />
        </linearGradient>
        <pattern id={id + 'mesh'} width="4" height="4" patternUnits="userSpaceOnUse">
          {dark ? (
            <>
              <circle cx="1" cy="1" r=".8" fill="#060d17" />
              <circle cx="3" cy="3" r=".8" fill="#060d17" />
            </>
          ) : (
            <path d="M0 0l4 4m0-4L0 4" stroke="#fff4e8" strokeWidth=".72" fill="none" />
          )}
        </pattern>
      </defs>
      {dark ? (
        <g transform="rotate(-25 70 70)">
          <rect x="61" y="106" width="18" height="31" rx="4" fill={body} />
          <path d="M34 75v13q0 32 36 32t36-32V75" fill="none" stroke="#070e19" strokeWidth="9" strokeLinecap="round" />
          <path d="M31 75v13q0 35 39 35t39-35V75" fill="none" stroke="#639997" strokeWidth="1.7" />
          <rect x="42" y="40" width="56" height="68" rx="13" fill={body} stroke="#0a1120" strokeWidth="2" />
          <path d="M46 57q21 5 48 0" fill="none" stroke="#606c76" strokeWidth="3" />
          <rect x="38" y="7" width="64" height="53" rx="21" fill={body} />
          <rect x="38" y="7" width="64" height="53" rx="21" fill={mesh} />
          <path d="M38 43V28Q38 7 59 7h20" fill="none" stroke="#81f6de" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M40 54q27 10 60 0" fill="none" stroke="#080f1c" strokeWidth="4" />
          <path d="M45 60q23 6 50 0" fill="none" stroke="#90abba" strokeWidth="1.4" />
          {[34, 106].map((x) => (
            <g key={x}>
              <circle cx={x} cy="77" r="8" fill="#405769" stroke="#101c29" strokeWidth="2" />
              <circle cx={x} cy="77" r="4" fill="#101821" />
            </g>
          ))}
          <rect x="58" y="72" width="24" height="5" rx="2.5" fill="#7efae1" />
          {[87, 92, 97].map((y) => (
            <rect key={y} x="55" y={y} width="30" height="2" rx="1" fill="#0c121c" />
          ))}
        </g>
      ) : (
        <g transform="rotate(15 70 70)">
          <rect x="62" y="108" width="16" height="28" rx="4" fill={body} />
          <path d="M30 80v23l40 23 40-23V80" fill="none" stroke="#b09cb8" strokeWidth="5" />
          <rect x="46" y="6" width="48" height="109" rx="21" fill={body} stroke="#fff1df" strokeWidth="1.5" />
          <rect x="49" y="9" width="42" height="52" rx="18" fill="#817886" />
          <rect x="49" y="9" width="42" height="52" rx="18" fill={mesh} />
          <path d="M70 7v52M48 33h44" fill="none" stroke="#efe6e5" strokeWidth="3" />
          <path d="M46 56h48v43q0 17-24 17t-24-17z" fill={body} />
          <path d="M46 56h48M46 60h48" stroke="#d4976f" strokeWidth="2" />
          <circle cx="70" cy="74" r="7" fill="#edd4b6" stroke="#a66b58" strokeWidth="1.6" />
          <circle cx="70" cy="74" r="3" fill="#3c354e" />
          <path
            d="M32 84l22 21 16-21 17 20 21-20m-76 21 22-21 16 21 17-21 21 21"
            fill="none"
            stroke="#7f637b"
            strokeWidth="1.5"
          />
          <path d="M30 84h80m-80 20h80" stroke="#fff6ec" strokeWidth="4.3" strokeLinecap="round" />
          <path d="M32 81v26m76-26v26" stroke="#e2a982" strokeWidth="4" strokeLinecap="round" />
        </g>
      )}
    </svg>
  )
}
