import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Chrome text sizes (global.css) are font sizes, so a text colour after one must not drop it.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: { "font-size": [{ text: ["chrome", "chrome-lg", "chrome-sm", "chrome-xs"] }] },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
