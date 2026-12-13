/** The three layers of the ScaleCAD mark seen from above, with an upload arrow. */
export function UploadMark() {
  return (
    <svg viewBox="0 0 264 170" width="264" height="170" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="metal" x1="0" y1="0" x2="1" y2="0">
          <stop stopColor="#cbd0cc" />
          <stop offset=".5" stopColor="#f4f6f4" />
          <stop offset=".505" stopColor="#abb2ad" />
          <stop offset="1" stopColor="#e1e5e1" />
        </linearGradient>
      </defs>
      <g stroke="#9da59e" strokeDasharray="3 4">
        <path d="m10 99 122 63 122-63M10 122l122-63 122 63M132 165v-22" />
        <path d="M51 68v55m162-55v55" />
      </g>
      <g stroke="#404843" strokeLinejoin="round" strokeWidth="1.4">
        <path d="m51 103 81 42 81-42v10l-81 42-81-42Z" fill="url(#metal)" />
        <path d="m51 103 81-42 81 42-81 42Z" fill="#f1f3f0" />
        <path d="m51 80 81 42 81-42v10l-81 42-81-42Z" fill="#ee4d13" />
        <path d="m51 80 81-42 81 42-81 42Z" fill="#ff7137" />
        <path d="m51 57 81 42 81-42v10l-81 42-81-42Z" fill="url(#metal)" />
        <path d="m51 57 81-42 81 42-81 42Z" fill="white" />
      </g>
      <ellipse cx="132" cy="60" rx="21" ry="8" fill="#dce0db" />
      <path d="M132 58V7m-20 20 20-20 20 20" stroke="white" strokeWidth="15" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M132 58V7m-20 20 20-20 20 20" stroke="#141714" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
