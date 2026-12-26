import React from "react";

export function VerseMedallion({ number }: { number: number }) {
  return <span className="verse-medallion" aria-label={`Ayah ${number}`}>{number}</span>;
}
