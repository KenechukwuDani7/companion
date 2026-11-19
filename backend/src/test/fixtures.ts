import { MemoryRepo } from "../data/memoryRepo.js";

export const UID = "owner-uid";
/** Sunday 2026-11-15 12:00 in Lagos (UTC+1). */
export const NOW = new Date("2026-11-15T11:00:00Z");
export const TZ = "Africa/Lagos";

export function seededRepo(): MemoryRepo {
  return new MemoryRepo().seed(UID, {
    profile: { heightCm: 178, dateOfBirth: "1997-03-02", sex: "male", activityLevel: "moderate" },
    goals: [
      { id: "g-fat", name: "Lose fat", kind: "weight", targetWeightKg: 72, targetDate: "2027-02-28", paceKgPerWeek: 0.4 },
      { id: "g-ds", name: "Data science course", kind: "weekly_hours", weeklyHours: 5 },
      { id: "g-gym", name: "Gym", kind: "times_per_week", weeklyHours: 6, sessionsPerWeek: 4 },
    ],
    timetable: {
      Mon: [{ start: "07:00", end: "08:00", title: "Gym" }, { start: "09:00", end: "17:00", title: "Work" }],
      Wed: [{ start: "07:00", end: "08:00", title: "Gym" }, { start: "09:00", end: "17:00", title: "Work" }, { start: "19:00", end: "20:30", title: "Course block" }],
    },
    meals: [
      { date: "2026-11-10", slot: "lunch", food: "jollof rice with grilled chicken", kcal: 689 },
      { date: "2026-11-10", slot: "dinner", food: "eba and egusi", kcal: 1352 },
    ],
    transactions: [
      { id: "OPAY-1", date: "2026-11-15", time: "08:10", direction: "out", amountKobo: 300_000, counterparty: "CHIDI OKAFOR", category: "transfer_to_person", categorySource: "auto", source: "opay_email", createdAt: "2026-11-15T07:10:00Z" },
      { id: "OPAY-2", date: "2026-11-15", time: "12:40", direction: "out", amountKobo: 450_000, counterparty: "CHOWDECK", category: "food", categorySource: "auto", source: "opay_email", createdAt: "2026-11-15T11:40:00Z" },
      { id: "OPAY-3", date: "2026-11-15", time: "15:05", direction: "out", amountKobo: 125_000, counterparty: "XYZ 0412", source: "opay_email", createdAt: "2026-11-15T14:05:00Z" },
      { id: "OPAY-4", date: "2026-11-15", time: "10:00", direction: "in", amountKobo: 15_000_000, counterparty: "ACME SOLUTIONS LTD", category: "client_business", categorySource: "auto", source: "opay_email", createdAt: "2026-11-15T09:00:00Z" },
    ],
    weighins: [
      { date: "2026-10-05", kg: 79.8 }, { date: "2026-10-12", kg: 79.4 }, { date: "2026-11-14", kg: 78.4 },
    ],
  });
}
