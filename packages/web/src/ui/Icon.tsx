const paths = {
  build: "M3 20V10l6 3V9l6 4 1-10h4l1 17H3ZM7 17h1m3 0h1m3 0h1",
  produce: "M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M8 5l9 5",
  factoryPurchase: "M2 4h3l3 12h11l2-9H6M9 20h1m7 0h1",
  harborPurchase: "M2 12h20M5 12V8l7-5 7 5v4M5 12v9m14 0v-9M9 21v-4h6v4",
  sail: "M2 13l10-4 10 4-3 5M5 18l-3-5M6 11V6h12v5M12 6V3M3 21q2-2 4 0t5 0t5 0t4 0",
  reprice: "M3 3h9l10 10-9 9L3 12ZM7 7h1v1H7Z",
  callBank: "M2 9l10-6 10 6H2ZM5 12v6m5-6v6m4-6v6m5-6v6M2 21h20",
  anchor: "M12 8v13M5 12H2c0 5 6 9 10 9s10-4 10-9h-3M7 11h10M15 5a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
  island: "M3 20q9-8 18 0H3Zm8-4 2-9M5 10q2-7 8-3 6-4 8 3M8 3q4 0 5 4 1-4 5-4",
  loan: "M2 5h20v14H2zM6 12h.5m11 0h.5M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  endTurn: "M3 12h17M14 6l6 6-6 6",
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
