"use client";

import { createContext } from "react";

import type { Clock } from "./batches";

/** The reader's clock, when whoever renders the page keeps one. */
export const ClockContext = createContext<Clock | null>(null);
