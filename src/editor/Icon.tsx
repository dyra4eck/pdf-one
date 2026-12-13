const paths = {
  select: 'M5 3l14 10-7 1-3 7z',
  edit: 'M4 20l5-1L20 8l-4-4L5 15z M13 7l4 4',
  text: 'M3 7V4h12v3M9 4v16m-4 0h8m5-9v8m-4-4h8',
  image: 'M3 4h18v16H3z M3 17l5-5 4 4 4-6 5 7 M8 8h1v1H8z',
  draw: 'M9 14L19 3l2 2-9 12M9 14c-6 0-3 5-7 6 6 2 11 0 10-3z',
  highlight: 'M5 15L16 4l5 5-11 11z M6 16l-3 3 2 2 3-3M14 20h7',
  signature: 'M3 17C12 6 12 1 8 4S2 21 9 16s3-6 4-2 2-3 4-1 2 2 4 1 M3 20h18',
  left: 'M4 10a8 8 0 1 1 2 8 M4 4v6h6',
  right: 'M20 10a8 8 0 1 0-2 8 M20 4v6h-6',
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="16"
      height="16"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
