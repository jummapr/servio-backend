import type { Doc } from '../_generated/dataModel';

/**
 * Wire serializers.
 *
 * Convex stores timestamps as epoch milliseconds (the documented best
 * practice), while the existing mobile clients consume ISO-8601 strings from
 * the REST API. These helpers keep the Convex wire shapes a drop-in match for
 * the REST shapes so the apps can migrate one screen at a time.
 */

export function iso(ms: number): string;
export function iso(ms: number | undefined | null): string | null;
export function iso(ms: number | undefined | null): string | null {
  return ms === undefined || ms === null ? null : new Date(ms).toISOString();
}

export function workerWire(doc: Doc<'workers'>) {
  return {
    id: doc.legacyId,
    userId: doc.userId,
    fullName: doc.fullName ?? null,
    city: doc.city ?? null,
    kycStatus: doc.kycStatus,
    kycReason: doc.kycReason ?? null,
    ratingAvg: doc.ratingAvg,
    ratingCount: doc.ratingCount,
    jobsCompleted: doc.jobsCompleted,
    status: doc.status,
    skills: doc.skills,
  };
}

export function workerLocationWire(doc: Doc<'workerLocations'>) {
  return {
    workerId: doc.workerId,
    lat: doc.lat,
    lng: doc.lng,
    isOnline: doc.isOnline,
    updatedAt: iso(doc.updatedAt),
    label: doc.label ?? null,
    placeId: doc.placeId ?? null,
    placeKind: doc.placeKind ?? null,
    area: doc.area ?? null,
    source: doc.source,
  };
}

export function requestWire(doc: Doc<'requests'>) {
  return {
    id: doc.legacyId,
    customerId: doc.customerId,
    customerName: doc.customerName ?? null,
    serviceId: doc.serviceId,
    serviceName: doc.serviceName ?? null,
    serviceSlug: doc.serviceSlug ?? null,
    title: doc.title,
    description: doc.description ?? null,
    photos: doc.photos,
    answers: doc.answers,
    addressId: doc.addressId ?? null,
    addressLabel: doc.addressLabel ?? null,
    addressLine1: doc.addressLine1 ?? null,
    addressLine2: doc.addressLine2 ?? null,
    addressCity: doc.addressCity ?? null,
    addressPincode: doc.addressPincode ?? null,
    lat: doc.lat,
    lng: doc.lng,
    status: doc.status,
    radiusKm: doc.radiusKm,
    cancellationReason: doc.cancellationReason ?? null,
    directWorkerId: doc.directWorkerId ?? null,
    offerCount: doc.offerCount,
    expiresAt: iso(doc.expiresAt),
    createdAt: iso(doc.createdAt),
    updatedAt: iso(doc.updatedAt),
  };
}

export function notificationWire(doc: Doc<'notifications'>) {
  return {
    id: doc.legacyId,
    userId: doc.userId,
    type: doc.type,
    title: doc.title,
    body: doc.body ?? null,
    data: doc.data,
    readAt: iso(doc.readAt),
    createdAt: iso(doc.createdAt),
  };
}

export function broadcastWire(doc: Doc<'broadcasts'>) {
  return {
    id: doc.legacyId,
    title: doc.title,
    body: doc.body,
    type: doc.type,
    createdAt: iso(doc.createdAt),
  };
}

export function chatWire(doc: Doc<'chatMessages'>) {
  return {
    id: doc.legacyId,
    jobId: doc.jobLegacyId,
    senderId: doc.senderId,
    text: doc.text,
    readAt: iso(doc.readAt),
    createdAt: iso(doc.createdAt),
  };
}

export function offerWire(doc: Doc<'requestOffers'>) {
  return {
    id: doc.legacyId,
    requestId: doc.requestLegacyId,
    status: doc.status,
    sentAt: iso(doc.sentAt),
    title: doc.requestTitle,
    description: doc.requestDescription ?? null,
    photos: doc.requestPhotos,
    answers: doc.requestAnswers,
    serviceId: doc.serviceId,
    serviceName: doc.serviceName ?? null,
    serviceSlug: doc.serviceSlug ?? null,
    lat: doc.lat,
    lng: doc.lng,
    expiresAt: iso(doc.expiresAt),
    createdAt: iso(doc.createdAt),
    directWorkerId: doc.directWorkerId ?? null,
    customerName: doc.customerName ?? null,
    customerImage: null,
    addressLabel: doc.addressLabel ?? null,
    addressLine1: doc.addressLine1 ?? null,
    addressLine2: doc.addressLine2 ?? null,
    addressCity: doc.addressCity ?? null,
    addressPincode: doc.addressPincode ?? null,
  };
}

export function jobWire(doc: Doc<'jobs'>) {
  return {
    id: doc.legacyId,
    requestId: doc.requestLegacyId,
    customerId: doc.customerId,
    customerName: doc.customerName ?? null,
    customerImage: doc.customerImage ?? null,
    workerId: doc.workerId,
    workerUserId: doc.workerUserId,
    workerName: doc.workerName ?? null,
    serviceId: doc.serviceId,
    serviceName: doc.serviceName ?? null,
    serviceSlug: doc.serviceSlug ?? null,
    status: doc.status,
    quotePaisa: doc.quotePaisa ?? null,
    quoteNote: doc.quoteNote ?? null,
    quoteDurationMin: doc.quoteDurationMin ?? null,
    labourPaisa: doc.labourPaisa ?? null,
    materialsPaisa: doc.materialsPaisa ?? null,
    paymentMethod: doc.paymentMethod ?? null,
    cancelledReason: doc.cancelledReason ?? null,
    requestTitle: doc.requestTitle ?? null,
    requestDescription: doc.requestDescription ?? null,
    requestPhotos: doc.requestPhotos,
    requestAnswers: doc.requestAnswers,
    requestLat: doc.lat ?? null,
    requestLng: doc.lng ?? null,
    addressLabel: doc.addressLabel ?? null,
    addressLine1: doc.addressLine1 ?? null,
    addressLine2: doc.addressLine2 ?? null,
    addressCity: doc.addressCity ?? null,
    addressPincode: doc.addressPincode ?? null,
    quoteExpiresAt: iso(doc.quoteExpiresAt),
    startedAt: iso(doc.startedAt),
    completedAt: iso(doc.completedAt),
    createdAt: iso(doc.createdAt),
    updatedAt: iso(doc.updatedAt),
  };
}

export function timelineWire(doc: Doc<'jobStatusEvents'>) {
  return {
    id: doc.legacyId,
    jobId: doc.jobLegacyId,
    fromStatus: doc.fromStatus ?? null,
    toStatus: doc.toStatus,
    actorType: doc.actorType,
    actorId: doc.actorId ?? null,
    metadata: doc.metadata,
    createdAt: iso(doc.createdAt),
  };
}
