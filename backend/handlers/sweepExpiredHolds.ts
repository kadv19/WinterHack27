import { sweepExpiredHolds } from "../domain/holdSweep";

export const handler = async () => sweepExpiredHolds();
