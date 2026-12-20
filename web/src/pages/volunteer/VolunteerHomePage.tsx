import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Card } from "../../components/Card";
import { LazyMapView as MapView, type MapMarker } from "../../components/LazyMapView";
import { Spinner } from "../../components/Spinner";
import { ErrorState } from "../../components/ErrorState";
import { EmptyState } from "../../components/EmptyState";
import { BottomSheet } from "../../components/BottomSheet";
import { StatusPill } from "../../components/StatusPill";
import { CountdownRing } from "../../components/CountdownRing";
import { PendingDecision } from "../../components/PendingDecision";
import { StatusSteps } from "../../components/StatusSteps";
import { usePoll } from "../../hooks/usePoll";
import { useCountdown } from "../../hooks/useCountdown";
import { api, ConflictError, ApiHttpError } from "../../api";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../components/ToastProvider";
import { parseItemKey, type Bundle, type Decision, type Location, type Offer } from "@shared/contract";
import { itemTypeIcon, itemTypeLabel, sizeLabel } from "../../lib/bundles";
import {
  findLocation,
  getPoints,
  locationName,
  shortLocationId,
} from "../../lib/locations";
import {
  estimateEtaMinutes,
  formatDistanceKm,
  formatEta,
  getCurrentPosition,
  haversineKm,
  type LatLng,
} from "../../lib/geo";
import { getImpact, recordDelivery, type ImpactSummary } from "../../lib/impact";
import { useRoutes, type RouteLeg } from "../../lib/useRoutes";
import { formatDistance, formatEta as formatRouteEta } from "../../lib/routing";
import { injectMockReroute } from "../../mock/mockApi";
import { getStoredLocale, t } from "../../i18n";
import { isDemoMode } from "../../lib/demo";
import {
  getRerouteHistory,
  historyStripText,
  type RerouteHistoryEntry,
} from "../../lib/rerouteHistory";

interface ConflictState {
  message: string;
  suggestion?: string;
  nextOffer: Offer | null;
}

interface DoneState {
  qty: number;
  shelterId: string;
  impact: ImpactSummary;
}

function suggestionText(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.message === "string") return record.message;
    if (typeof record.text === "string") return record.text;
  }
  return undefined;
}

function bundleForOffer(offer: Offer | null | undefined, bundles: Bundle[] | undefined): Bundle | undefined {
  if (!offer || !bundles) return undefined;
  return bundles.find((b) => b.bundleId === offer.bundleId);
}

function ItemSummary({ offer }: { offer: Offer }) {
  const parsed = parseItemKey(offer.itemKey);
  return (
    <div className="flex items-center gap-3">
      <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-sand-50 text-2xl ring-1 ring-sand-200" aria-hidden="true">
        {parsed ? itemTypeIcon(parsed.itemType) : "📦"}
      </span>
      <div className="min-w-0">
        <p className="text-lg font-bold text-brand-900">
          {offer.qty} × {parsed ? itemTypeLabel(parsed.itemType) : "items"}
        </p>
        <p className="text-sm text-slate-700">
          Size: {parsed ? sizeLabel(parsed.size) : offer.itemKey}
        </p>
      </div>
    </div>
  );
}

function WhyMatch({ reason }: { reason: string }) {
  return (
    <div className="flex gap-2 rounded-xl border border-brand-100 bg-white/80 px-3 py-2.5 text-sm text-brand-900">
      <svg
        className="mt-0.5 h-4 w-4 shrink-0 text-brand-600"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="4" />
        <path d="M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6l1.4 1.4m10 10 1.4 1.4m0-12.8-1.4 1.4m-10 10-1.4 1.4" />
      </svg>
      <p>
        <span className="font-semibold">Why this match: </span>
        {reason}
      </p>
    </div>
  );
}

function RouteSummary({
  offer,
  bundle,
  position,
}: {
  offer: Offer;
  bundle?: Bundle;
  position: LatLng | null;
}) {
  const pickup = findLocation(bundle?.pointId);
  const shelter = findLocation(offer.shelterId);
  const pickupName = pickup?.name ?? (bundle ? `Pickup ${shortLocationId(bundle.pointId)}` : "Pickup point");
  const shelterName = shelter?.name ?? `Shelter ${shortLocationId(offer.shelterId)}`;

  let distanceLabel = "";
  let etaLabel = "";
  if (pickup && shelter) {
    const routeKm = haversineKm(pickup, shelter);
    const totalKm = position ? haversineKm(position, pickup) + routeKm : routeKm;
    distanceLabel = formatDistanceKm(totalKm);
    etaLabel = formatEta(estimateEtaMinutes(totalKm));
  }

  return (
    <div className="space-y-2 rounded-xl border border-sand-200 bg-sand-50 px-3 py-3">
      <p className="text-sm text-slate-700">
        <span className="font-semibold text-brand-900">From:</span> {pickupName}
      </p>
      <p className="text-sm text-slate-700">
        <span className="font-semibold text-brand-900">To:</span> {shelterName}
      </p>
      {distanceLabel && etaLabel && (
        <p className="text-sm font-semibold text-brand-800" title="Approximate travel estimate from known pickup and shelter coordinates.">
          ≈ {distanceLabel} · ≈ {etaLabel}
          <span className="ml-1 text-xs font-normal text-slate-600">(approx.)</span>
        </p>
      )}
    </div>
  );
}

export function VolunteerHomePage() {
  const { push, notifyError } = useToast();
  const { isMock } = useAuth();
  const demo = isDemoMode();
  const showDebug = isMock && !demo;
  const points = useMemo(() => getPoints(), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [simulateConflict, setSimulateConflict] = useState(false);
  const [expireOffers, setExpireOffers] = useState(false);
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [noMatch, setNoMatch] = useState(false);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [done, setDone] = useState<DoneState | null>(null);
  const [position, setPosition] = useState<LatLng | null>(null);
  const [manualLat, setManualLat] = useState(String(import.meta.env.VITE_SEED_CENTER_LAT || "12.9716"));
  const [manualLng, setManualLng] = useState(String(import.meta.env.VITE_SEED_CENTER_LNG || "77.5946"));
  const [impact, setImpact] = useState<ImpactSummary>(() => getImpact());
  const [locale, setLocale] = useState(() => getStoredLocale());
  const [history, setHistory] = useState<RerouteHistoryEntry[]>(() => getRerouteHistory());
  const [activeDecision, setActiveDecision] = useState<Decision | null>(null);
  const resolvedDecisionIdsRef = useRef<Set<string>>(new Set());

  const me = usePoll(
    () => api.getMeOffers(expireOffers ? { expireOffers: true } : undefined),
    2000,
  );
  const bundlesQ = usePoll(() => api.listBundles({}), 5000);

  const offer = me.data?.offers.find((o) => o.status === "PENDING") ?? null;
  const allocation =
    me.data?.allocations.find((a) => a.status === "CLAIMED" || a.status === "IN_TRANSIT") ?? null;
  const serverDecision = me.data?.pendingDecisions[0] ?? null;
  const offerCountdown = useCountdown(offer?.expiresAt ?? null);
  const nextOfferCountdown = useCountdown(conflict?.nextOffer?.expiresAt ?? null);
  const offerBundle = bundleForOffer(offer, bundlesQ.data?.bundles);
  const offerPickup = findLocation(offerBundle?.pointId);
  const offerShelter = findLocation(offer?.shelterId);

  useEffect(() => {
    if (!expireOffers) return;
    void me.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expireOffers]);

  // Pin a pending decision while the full-screen card is open so a poll that
  // drops the resolved decision does not unmount the confirmation animation.
  useEffect(() => {
    if (!serverDecision) return;
    if (resolvedDecisionIdsRef.current.has(serverDecision.decisionId)) return;
    setActiveDecision(serverDecision);
  }, [serverDecision]);

  const refreshMe = me.refresh;

  const handleDecisionResolved = useCallback(() => {
    setActiveDecision((current) => {
      if (current) resolvedDecisionIdsRef.current.add(current.decisionId);
      return null;
    });
    setHistory(getRerouteHistory());
    setLocale(getStoredLocale());
    void refreshMe();
  }, [refreshMe]);

  const activePickup = allocation ? findLocation(allocation.pickupPointId) : undefined;
  const activeShelter = allocation ? findLocation(allocation.shelterId) : undefined;

  const activeMarkers = useMemo<MapMarker[]>(() => {
    if (!allocation) return [];
    const markers: MapMarker[] = [];
    if (activePickup) {
      markers.push({ id: activePickup.id, kind: "point", lat: activePickup.lat, lng: activePickup.lng, label: activePickup.name });
    }
    if (activeShelter) {
      markers.push({ id: activeShelter.id, kind: "shelter", lat: activeShelter.lat, lng: activeShelter.lng, label: activeShelter.name });
    }
    if (position) {
      markers.push({ id: "driver", kind: "driver", lat: position.lat, lng: position.lng, label: "You (driver)" });
    }
    return markers;
  }, [allocation, activePickup, activeShelter, position]);

  const routeLegs = useMemo<RouteLeg[]>(() => {
    if (!allocation || !activePickup || !activeShelter) return [];
    const legs: RouteLeg[] = [];
    if (position) {
      legs.push({
        id: "driver-pickup",
        from: position,
        to: { lat: activePickup.lat, lng: activePickup.lng },
        color: "#2563eb",
      });
    }
    legs.push({
      id: "pickup-shelter",
      from: { lat: activePickup.lat, lng: activePickup.lng },
      to: { lat: activeShelter.lat, lng: activeShelter.lng },
      color: "#e35a19",
      highlight: true,
    });
    return legs;
  }, [allocation, activePickup, activeShelter, position]);

  const { lines: activeRouteLines, results: activeRouteResults } = useRoutes(routeLegs);
  const shelterLeg = activeRouteResults["pickup-shelter"];

  async function requestOffer(location: LatLng) {
    setBusy("find");
    setNoMatch(false);
    try {
      await api.generateOffer({ lat: location.lat, lng: location.lng });
      setPosition(location);
      setLocationPickerOpen(false);
      setExpireOffers(false);
      setConflict(null);
      setDone(null);
      await me.refresh();
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 404) {
        setNoMatch(true);
      } else {
        notifyError(err);
      }
    } finally {
      setBusy(null);
    }
  }

  async function findMe() {
    setBusy("find");
    setGeoError(null);
    try {
      const pos = await getCurrentPosition();
      await requestOffer(pos);
    } catch (err) {
      setGeoError(err instanceof Error ? err.message : "Could not get your location.");
      setLocationPickerOpen(true);
      setBusy(null);
    }
  }

  async function choosePoint(point: Location) {
    await requestOffer({ lat: point.lat, lng: point.lng });
  }

  async function chooseManualCoords(e: FormEvent) {
    e.preventDefault();
    const lat = Number(manualLat);
    const lng = Number(manualLng);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      setGeoError("Enter a valid latitude (-90 to 90) and longitude (-180 to 180).");
      return;
    }
    await requestOffer({ lat, lng });
  }

  async function acceptOffer(offerToAccept: Offer, fromConflict = false) {
    if (!offerToAccept) return;
    setBusy("accept");
    try {
      await api.acceptOffer(offerToAccept.offerId, { simulateConflict: fromConflict ? false : simulateConflict });
      setConflict(null);
      setDone(null);
      setExpireOffers(false);
      push({
        tone: "success",
        title: "Offer accepted",
        message: "Allocation created. Head to the pickup point.",
      });
      await me.refresh();
    } catch (err) {
      if (err instanceof ConflictError) {
        const refreshed = await api.getMeOffers();
        const next =
          refreshed.offers.find((o) => o.status === "PENDING" && o.expiresAt > Date.now()) ??
          refreshed.offers.find((o) => o.status === "PENDING") ??
          null;
        setConflict({
          message: err.message,
          suggestion: suggestionText(err.suggestion),
          nextOffer: next,
        });
        setSimulateConflict(false);
        notifyError(err);
        await me.refresh();
      } else {
        notifyError(err);
      }
    } finally {
      setBusy(null);
    }
  }

  async function declineOffer(offerToDecline: Offer) {
    setBusy("decline");
    try {
      await api.declineOffer(offerToDecline.offerId);
      setConflict(null);
      push({ tone: "info", title: "Offer declined", message: "We'll look for another match." });
      await me.refresh();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(null);
    }
  }

  async function pickupAction() {
    if (!allocation) return;
    setBusy("pickup");
    try {
      await api.pickupAllocation(allocation.allocationId);
      push({ tone: "success", title: "Picked up", message: "You're on the way. Drive safe." });
      await me.refresh();
    } catch (err) {
      notifyError(err);
      await me.refresh();
    } finally {
      setBusy(null);
    }
  }

  async function deliverAction() {
    if (!allocation) return;
    const delivered = allocation;
    setBusy("deliver");
    try {
      await api.deliverAllocation(delivered.allocationId);
      const nextImpact = recordDelivery(delivered.shelterId, delivered.qty);
      setImpact(nextImpact);
      setDone({ qty: delivered.qty, shelterId: delivered.shelterId, impact: nextImpact });
      push({ tone: "success", title: "Delivered", message: "Delivery recorded. Thank you." });
      await me.refresh();
    } catch (err) {
      notifyError(err);
      await me.refresh();
    } finally {
      setBusy(null);
    }
  }

  function resetToIdle() {
    setDone(null);
    setConflict(null);
    setNoMatch(false);
    setExpireOffers(false);
    void me.refresh();
  }

  function simulateReroute() {
    const next = injectMockReroute();
    setActiveDecision(next);
    void me.refresh();
  }

  if (me.loading && !me.data) {
    return <Spinner label="Loading your offers..." />;
  }
  if (me.error && !me.data) {
    return <ErrorState message={me.error.message} onRetry={() => void me.refresh()} />;
  }

  const showOffer = !allocation && !!offer;
  const showDone = !allocation && !offer && !!done;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="page-title">Volunteer dashboard</h1>
          <p className="muted mt-1">Find a pickup, carry it, and finish the run. We'll reroute you if a shelter's need changes.</p>
        </div>
        {showDebug && (
          <label className="flex min-h-[44px] items-center gap-2 rounded-xl border border-sand-200 bg-white px-3 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={simulateConflict}
              onChange={(e) => setSimulateConflict(e.target.checked)}
              aria-label="Simulate a 409 conflict on the next accept"
            />
            Next accept → 409
          </label>
        )}
      </div>

      {activeDecision && (
        <PendingDecision
          key={activeDecision.decisionId}
          decision={activeDecision}
          pickupPointId={
            me.data?.allocations.find((a) => a.allocationId === activeDecision.allocationId)?.pickupPointId ??
            allocation?.pickupPointId
          }
          driverPosition={position}
          onResolved={handleDecisionResolved}
          onRequestRefresh={refreshMe}
        />
      )}

      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl border border-sand-200 bg-white px-4 py-2.5 text-sm shadow-card"
        role="status"
        aria-label={t(locale, "historyTitle")}
      >
        <span className="font-bold text-brand-900">{t(locale, "historyTitle")}</span>
        <span className="min-w-0 flex-1 text-slate-700">{historyStripText(locale, history)}</span>
      </div>

      {conflict ? (
        <Card title="Just claimed by someone else" subtitle="Here is your next best match." className="border-warm-200 bg-gradient-to-b from-warm-50/70 to-white">
          <div className="space-y-3">
            <div className="rounded-xl border border-warm-200 bg-white px-4 py-3" role="alert">
              <p className="text-sm font-semibold text-brand-900">{conflict.message}</p>
              {conflict.suggestion && <p className="mt-1 text-sm text-slate-700">{conflict.suggestion}</p>}
            </div>

            {conflict.nextOffer ? (
              <div className="rounded-xl border border-sand-200 bg-white px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <ItemSummary offer={conflict.nextOffer} />
                  <CountdownRing expiresAt={conflict.nextOffer.expiresAt} />
                </div>
                <div className="mt-3">
                  <RouteSummary
                    offer={conflict.nextOffer}
                    bundle={bundleForOffer(conflict.nextOffer, bundlesQ.data?.bundles)}
                    position={position}
                  />
                </div>
                <div className="mt-3">
                  <WhyMatch reason={conflict.nextOffer.reason} />
                </div>
                <button
                  className="btn-primary mt-3 w-full"
                  onClick={() => void acceptOffer(conflict.nextOffer!, true)}
                  disabled={!!busy || nextOfferCountdown.expired}
                >
                  {busy === "accept" ? "Accepting..." : nextOfferCountdown.expired ? "Next match expired" : "Accept next match"}
                </button>
              </div>
            ) : (
              <EmptyState
                title="No next match right now"
                body="We'll keep looking. Try again in a moment."
                action={<button className="btn-primary" onClick={() => void findMe()}>Find another pickup</button>}
              />
            )}

            <button
              className="btn-secondary w-full"
              onClick={() => {
                setConflict(null);
                void findMe();
              }}
              disabled={!!busy}
            >
              Find another pickup
            </button>
          </div>
        </Card>
      ) : allocation ? (
        <Card title="Active run" subtitle="Pickup and delivery steps for this allocation." className="border-brand-100">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-lg font-bold text-brand-900">
                  {allocation.qty} × {parseItemKey(allocation.itemKey) ? itemTypeLabel(parseItemKey(allocation.itemKey)!.itemType) : allocation.itemKey}
                </p>
                <p className="mt-1 text-sm text-slate-700">
                  Pickup: {activePickup?.name ?? `Point ${shortLocationId(allocation.pickupPointId)}`}
                </p>
                <p className="text-sm text-slate-700">
                  Deliver to: {activeShelter?.name ?? `Shelter ${shortLocationId(allocation.shelterId)}`}
                </p>
              </div>
              <StatusPill status={allocation.status} />
            </div>

            <div data-tour="status-steps">
              <StatusSteps status={allocation.status} />
            </div>

            <div data-tour="route-map">
              <MapView
                markers={activeMarkers}
                routes={activeRouteLines}
                height={300}
                showLegend
                focusId={position ? "driver" : null}
              />
            </div>
            {shelterLeg && (
              <p className="inline-flex items-center gap-1.5 rounded-full bg-sand-50 px-3 py-1 text-xs font-semibold text-brand-800 ring-1 ring-inset ring-sand-200">
                <span className="h-1.5 w-1.5 rounded-full bg-warm-500" aria-hidden="true" />
                To shelter: {formatDistance(shelterLeg.distanceM)} · {formatRouteEta(shelterLeg.durationS)}
                {shelterLeg.approximate ? " (estimate)" : " by road"}
              </p>
            )}

            <div className="grid gap-2 sm:grid-cols-2">
              <button
                className="btn-primary min-h-[52px] w-full"
                onClick={() => void pickupAction()}
                disabled={!!busy || allocation.status !== "CLAIMED"}
              >
                {busy === "pickup" ? "Saving..." : "Picked up"}
              </button>
              <button
                className="btn-warm min-h-[52px] w-full"
                onClick={() => void deliverAction()}
                disabled={!!busy || allocation.status !== "IN_TRANSIT"}
              >
                {busy === "deliver" ? "Saving..." : "Mark delivered"}
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Tap buttons work at every step. If a shelter reduces its need while you are on the way, a reroute decision will appear above.
            </p>
          </div>
        </Card>
      ) : showOffer && offer ? (
        <div data-tour="offer-card">
        <Card
          title="Your next pickup"
          subtitle="Reserved for a short time. Accept to lock it in."
          action={<CountdownRing expiresAt={offer.expiresAt} />}
          className="border-brand-100 bg-gradient-to-b from-brand-50/50 to-white"
        >
          <div className="space-y-3">
            <ItemSummary offer={offer} />
            <RouteSummary offer={offer} bundle={offerBundle} position={position} />
            <WhyMatch reason={offer.reason} />

            {offerCountdown.expired && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-800" role="status">
                This offer expired. Accept is disabled — find another pickup.
              </div>
            )}

            <div className="grid gap-2 sm:grid-cols-2">
              <button
                className="btn-primary min-h-[52px] w-full"
                onClick={() => void acceptOffer(offer)}
                disabled={!!busy || offerCountdown.expired}
              >
                {busy === "accept" ? "Accepting..." : "Accept"}
              </button>
              <button
                className="btn-secondary min-h-[52px] w-full"
                onClick={() => void declineOffer(offer)}
                disabled={!!busy}
              >
                {busy === "decline" ? "Declining..." : "Decline"}
              </button>
            </div>

            {offerCountdown.expired && (
              <button className="btn-secondary w-full" onClick={() => { setExpireOffers(false); void findMe(); }}>
                Find another pickup
              </button>
            )}
          </div>
        </Card>
        </div>
      ) : showDone && done ? (
        <Card title="Thank you" subtitle="This run is complete." className="border-emerald-200 bg-emerald-50/40">
          <div className="space-y-4 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-700 text-2xl text-white" aria-hidden="true">
              ✓
            </div>
            <div>
              <p className="text-lg font-bold text-brand-900">Delivery recorded</p>
              <p className="mt-1 text-sm text-slate-700">
                {done.qty} items delivered to {locationName(done.shelterId, `Shelter ${shortLocationId(done.shelterId)}`)}.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-emerald-200 bg-white px-3 py-3">
                <p className="text-2xl font-bold text-brand-900">{done.impact.itemsDelivered}</p>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">Items delivered today</p>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-white px-3 py-3">
                <p className="text-2xl font-bold text-brand-900">{done.impact.shelterIds.length}</p>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">Shelters helped today</p>
              </div>
            </div>
            <p className="text-sm text-slate-700">
              Session impact: {impact.itemsDelivered} items · {impact.shelterIds.length} shelters.
            </p>
            <button
              className="btn-primary w-full min-h-[52px]"
              onClick={() => {
                resetToIdle();
                void findMe();
              }}
            >
              Find another pickup
            </button>
            <button className="btn-secondary w-full" onClick={resetToIdle}>
              Back to idle
            </button>
          </div>
        </Card>
      ) : (
        <Card title="Ready to help?" subtitle="We'll find the shelter that needs your car or bike most right now.">
          <div className="space-y-4">
            {noMatch && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
                <p className="font-semibold">No match right now.</p>
                <p className="mt-1">Needs may have changed. Try again in a moment or choose a different location.</p>
              </div>
            )}
            <button
              className="btn-primary min-h-[64px] w-full text-base"
              onClick={() => void findMe()}
              disabled={busy === "find"}
            >
              {busy === "find" ? "Finding your best pickup..." : "Find me a pickup"}
            </button>
            <p className="text-center text-xs text-slate-600">
              We use your location to find a nearby pickup. You can choose a manual location if location access is off.
            </p>
          </div>
        </Card>
      )}

      {showDebug && (
        <Card title="Demo controls" subtitle="Mock mode only — for testing the 409 and expiry states.">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm text-slate-700">
              <p><span className="font-semibold">409:</span> the next accept is rejected as “just claimed”.</p>
              <p><span className="font-semibold">Expiry:</span> force the current offer to 0:00.</p>
              <p>{t(locale, "simulateRerouteHelp")}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-warm"
                onClick={simulateReroute}
                disabled={!!activeDecision || !!busy}
              >
                {t(locale, "simulateReroute")}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setExpireOffers(true)}
                disabled={!offer || offerCountdown.expired || !!busy}
              >
                Expire offer now
              </button>
              {expireOffers && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setExpireOffers(false);
                    void me.refresh();
                  }}
                >
                  Reset expiry
                </button>
              )}
            </div>
          </div>
        </Card>
      )}

      <BottomSheet
        open={locationPickerOpen}
        title="Choose your location"
        subtitle="Location access is off or unavailable. Pick a collection point or enter coordinates."
        onClose={() => setLocationPickerOpen(false)}
        footer={
          <div className="flex gap-3">
            <button type="button" className="btn-secondary flex-1" onClick={() => setLocationPickerOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn-primary flex-1" onClick={() => { setLocationPickerOpen(false); void findMe(); }}>
              Retry my location
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          {geoError && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
              {geoError}
            </div>
          )}
          <div>
            <p className="label">Collection points</p>
            <div className="space-y-2">
              {points.map((point) => (
                <button
                  key={point.id}
                  type="button"
                  className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border border-sand-200 bg-white px-3 py-2 text-left hover:bg-sand-50"
                  onClick={() => void choosePoint(point)}
                  disabled={!!busy}
                >
                  <span>
                    <span className="block text-sm font-semibold text-brand-900">{point.name}</span>
                    <span className="block text-xs text-slate-600">{point.address}</span>
                  </span>
                  <span className="text-xs font-semibold text-brand-700">Use</span>
                </button>
              ))}
            </div>
          </div>
          <form onSubmit={chooseManualCoords} className="space-y-3 border-t border-sand-200 pt-4">
            <p className="label">Or enter coordinates</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="manual-lat">Latitude</label>
                <input id="manual-lat" className="input" type="number" step="0.0001" min={-90} max={90} value={manualLat} onChange={(e) => setManualLat(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="manual-lng">Longitude</label>
                <input id="manual-lng" className="input" type="number" step="0.0001" min={-180} max={180} value={manualLng} onChange={(e) => setManualLng(e.target.value)} />
              </div>
            </div>
            <button type="submit" className="btn-primary w-full" disabled={!!busy}>
              {busy === "find" ? "Finding..." : "Use these coordinates"}
            </button>
          </form>
        </div>
      </BottomSheet>
    </div>
  );
}
