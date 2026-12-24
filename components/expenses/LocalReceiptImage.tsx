import type { ComponentPropsWithoutRef } from "react";

/** Private previews are local blob/data URLs or authorized signed URLs. Never send them through an image optimizer. */
export function LocalReceiptImage({alt="Receipt", ...props}:ComponentPropsWithoutRef<"img">) {
  // eslint-disable-next-line @next/next/no-img-element -- User receipt evidence stays in its existing local/private source.
  return <img decoding="async" alt={alt} {...props} />;
}
