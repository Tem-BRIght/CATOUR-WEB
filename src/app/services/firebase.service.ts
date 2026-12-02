// src/app/services/firebase.service.ts
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { initializeApp, getApps } from 'firebase/app';
import {
  getFirestore,
  collection,
  collectionGroup,
  query,
  orderBy,
  limit,
  where,
  doc,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  writeBatch,
  Firestore,
  DocumentData,
  DocumentReference,
  CollectionReference,
  QueryDocumentSnapshot
} from 'firebase/firestore';
import {
  getStorage,
  ref as storageRef,
  uploadBytes,
  getDownloadURL
} from 'firebase/storage';

import { environment } from '../../environments/environment';

const firebaseApp = getApps().length ? getApps()[0] : initializeApp(environment.firebase);

@Injectable({ providedIn: 'root' })
export class FirebaseService {
  public readonly db: Firestore = getFirestore(firebaseApp);
  private get firestore(): Firestore { return this.db; }
  private storage = getStorage(firebaseApp);

  private normalizePath(path: string): string {
    return path.replace(/^\/+|\/+$/g, '');
  }

  private getDocRef(path: string): DocumentReference<DocumentData> {
    const normalized = this.normalizePath(path);
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length % 2 !== 0) {
      throw new Error(`Firestore document path must contain collections and document IDs (even number of segments): ${path}`);
    }
    return doc(this.firestore, normalized);
  }

  private getCollectionRef(path: string): CollectionReference<DocumentData> {
    const normalized = this.normalizePath(path);
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length % 2 === 0) {
      throw new Error(`Firestore collection path must contain an odd number of segments: ${path}`);
    }
    return collection(this.firestore, normalized);
  }

  private snapshotToData(snapshot: QueryDocumentSnapshot<DocumentData>) {
    return { id: snapshot.id, ...snapshot.data() };
  }

  /** Write/overwrite a document at path (collection/doc) */
  writeData(path: string, value: any): Promise<void> {
    const docRef = this.getDocRef(path);
    return setDoc(docRef, value);
  }

  /** Add a new document to a collection path and return the document reference */
  pushData(path: string, value: any) {
    const colRef = this.getCollectionRef(path);
    return addDoc(colRef, value);
  }

  /** Update fields in a document at path */
  updateData(path: string, value: any): Promise<void> {
    const docRef = this.getDocRef(path);
    return updateDoc(docRef, value);
  }

  /**
   * logActivity
   * Writes a one-off event straight into activityLog — for admin-initiated
   * actions that aren't already covered by the sessions trigger (e.g. a
   * manual note on a cancellation). Most events should come from
   * logSessionActivity (Cloud Function) instead of this.
   */
  async logActivity(entry: {
    type: 'booking' | 'started' | 'completed' | 'checkin' | 'cancelled';
    title: string;
    sessionId?: string;
    extra?: Record<string, any>;
  }): Promise<void> {
    const { collection, addDoc, serverTimestamp, getFirestore } = await import('firebase/firestore');
    const db = getFirestore();
    await addDoc(collection(db, 'activityLog'), {
      ...entry,
      timestamp: serverTimestamp(),
    });
  }

  /** Delete a document at path */
  deleteData(path: string): Promise<void> {
    const docRef = this.getDocRef(path);
    return deleteDoc(docRef);
  }

  /** Read a document or collection once */
  async getData(path: string): Promise<any> {
    const normalized = this.normalizePath(path);
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length === 0) {
      return null;
    }

    if (parts.length % 2 === 0) {
      // document path
      const docRef = this.getDocRef(path);
      const docSnap = await getDoc(docRef);
      return docSnap.exists() ? { id: docSnap.id, ...docSnap.data() } : null;
    }

    // collection path
    const colRef = this.getCollectionRef(path);
    const querySnap = await getDocs(colRef);
    const result: { [key: string]: any } = {};
    querySnap.forEach(docSnap => {
      result[docSnap.id] = { id: docSnap.id, ...docSnap.data() };
    });
    return result;
  }

  /** Alias for getData for backward compatibility */
  readData(path: string): Promise<any> {
    return this.getData(path);
  }

  /** Subscribe to document or collection changes and return unsubscribe */
  onValue(path: string, callback: (data: any) => void, onError?: (error: Error) => void): () => void {
    const normalized = this.normalizePath(path);
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length === 0) {
      throw new Error('Path cannot be empty for onValue');
    }

    if (parts.length % 2 === 0) {
      const docRef = this.getDocRef(path);
      const unsubscribe = onSnapshot(docRef, snapshot => {
        callback(snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null);
      }, onError);
      return unsubscribe;
    }

    const colRef = this.getCollectionRef(path);
    const unsubscribe = onSnapshot(colRef, snapshot => {
      const data: { [key: string]: any } = {};
      snapshot.forEach(docSnap => {
        data[docSnap.id] = { id: docSnap.id, ...docSnap.data() };
      });
      callback(data);
    }, onError);
    return unsubscribe;
  }

  listenTicketMessages(ticketId: string, callback: (messages: any[]) => void): () => void {
    const messagesRef = collection(this.firestore, 'supportTickets', ticketId, 'messages');
    return onSnapshot(messagesRef, snapshot => {
      callback(snapshot.docs.map(item => ({ id: item.id, ...item.data() }))
        .sort((a: any, b: any) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0)));
    });
  }

  async claimSupportTicket(ticketId: string, adminId: string, adminName: string): Promise<any> {
    const ticketRef = doc(this.firestore, 'supportTickets', ticketId);
    return runTransaction(this.firestore, async transaction => {
      const snapshot = await transaction.get(ticketRef);
      if (!snapshot.exists()) throw new Error('Ticket not found.');
      const ticket = snapshot.data() as any;
      if (ticket.assignedAdminId && ticket.assignedAdminId !== adminId) return ticket;
      if (!ticket.assignedAdminId) {
        transaction.update(ticketRef, { assignedAdminId: adminId, assignedAdminName: adminName, status: 'assigned' });
        return { ...ticket, assignedAdminId: adminId, assignedAdminName: adminName, status: 'assigned' };
      }
      return ticket;
    });
  }

  async sendSupportMessage(ticketId: string, adminId: string, text: string): Promise<void> {
    const ticketRef = doc(this.firestore, 'supportTickets', ticketId);
    const messageRef = doc(collection(this.firestore, 'supportTickets', ticketId, 'messages'));
    await runTransaction(this.firestore, async transaction => {
      const snapshot = await transaction.get(ticketRef);
      if (!snapshot.exists()) throw new Error('Ticket not found.');
      const ticket = snapshot.data() as any;
      if (ticket.assignedAdminId !== adminId) throw new Error('This ticket is assigned to another admin.');
      transaction.set(messageRef, {
        senderId: adminId,
        senderRole: 'admin',
        text: text.trim(),
        createdAt: serverTimestamp(),
        readAt: null,
      });
      transaction.update(ticketRef, {
        lastMessage: text.trim(),
        lastMessageAt: serverTimestamp(),
        lastMessageBySenderRole: 'admin',
        unreadByAdmin: false,
        unreadByUser: true,
      });
    });
  }

  async markSupportTicketRead(ticketId: string): Promise<void> {
    const ticketRef = doc(this.firestore, 'supportTickets', ticketId);
    await updateDoc(ticketRef, { unreadByAdmin: false });
    const snapshot = await getDocs(collection(this.firestore, 'supportTickets', ticketId, 'messages'));
    const unreadMessages = snapshot.docs.filter(item => !item.data()['readAt']);
    const batch = writeBatch(this.firestore);
    unreadMessages.forEach(item => {
      batch.update(item.ref, { readAt: serverTimestamp() });
    });
    if (unreadMessages.length) await batch.commit();
  }

  /** Listen to real-time data changes at a path and return an Observable. */
  listenToData(path: string): Observable<any> {
    return new Observable(subscriber => {
      const unsubscribe = this.onValue(path, data => subscriber.next(data));
      return unsubscribe;
    });
  }

  /** Listen to a bounded collection query without materializing its history. */
  listenToCollectionQuery(
    path: string,
    options: {
      orderByField?: string;
      direction?: 'asc' | 'desc';
      maxItems?: number;
      whereIn?: { field: string; values: any[] };
    } = {}
  ): Observable<any> {
    return new Observable(subscriber => {
      try {
        const constraints = [];
        if (options.whereIn) {
          constraints.push(where(options.whereIn.field, 'in', options.whereIn.values));
        }
        if (options.orderByField) {
          constraints.push(orderBy(options.orderByField, options.direction ?? 'desc'));
        }
        if (options.maxItems) {
          constraints.push(limit(options.maxItems));
        }

        const collectionQuery = query(this.getCollectionRef(path), ...constraints);
        const unsubscribe = onSnapshot(collectionQuery, snapshot => {
          const data: { [key: string]: any } = {};
          snapshot.forEach(docSnap => {
            data[docSnap.id] = { id: docSnap.id, ...docSnap.data() };
          });
          subscriber.next(data);
        }, err => subscriber.error(err));

        return unsubscribe;
      } catch (err) {
        subscriber.error(err);
        return () => {};
      }
    });
  }

  /**
   * Listen to real-time changes in a Firestore collection group (e.g. reviews).
   * This keeps dashboard in sync with feedback entries stored under: destinations/{destId}/reviews.
   */
  listenToCollectionGroup(group: string, orderByField?: string, direction: 'asc' | 'desc' = 'desc'): Observable<any[]> {
    return new Observable(subscriber => {
      try {
        let groupQuery = collectionGroup(this.firestore, group);
        if (orderByField) {
          groupQuery = query(groupQuery, orderBy(orderByField, direction));
        }

        const unsubscribe = onSnapshot(groupQuery, (snapshot: any) => {
          const docs = snapshot.docs.map((docSnap: any) => ({
            id:     docSnap.id,
            // destId = parent destination doc id (destinations/{destId}/reviews/{reviewId})
            destId: (docSnap.ref?.parent?.parent?.id) ?? '',
            ...docSnap.data(),
          }));
          subscriber.next(docs);
        }, (err: any) => subscriber.error(err));

        return unsubscribe;
      } catch (err) {
        subscriber.error(err);
        return () => {};
      }
    });
  }

  /**
   * Listen to a collection path but only return documents whose `dateField` lies
   * within the provided start (inclusive) and end (exclusive) Date range.
   * Returns an object map { id: doc } to match existing `listenToData` shape.
   */
  listenToCollectionWithDateRange(path: string, dateField: string, start: Date, end: Date): Observable<any> {
    return new Observable(subscriber => {
      try {
        const normalized = this.normalizePath(path);
        const parts = normalized.split('/').filter(Boolean);
        if (parts.length % 2 === 0) {
          throw new Error(`listenToCollectionWithDateRange expects a collection path: ${path}`);
        }

        const colRef = this.getCollectionRef(path);
        const q = query(colRef, where(dateField, '>=', start), where(dateField, '<', end));

        const unsubscribe = onSnapshot(q, snapshot => {
          const data: { [key: string]: any } = {};
          snapshot.forEach((docSnap: any) => data[docSnap.id] = { id: docSnap.id, ...docSnap.data() });
          subscriber.next(data);
        }, (err: any) => subscriber.error(err));

        return unsubscribe;
      } catch (err) {
        subscriber.error(err);
        return () => {};
      }
    });
  }

  // ─── Firebase Storage ────────────────────────────────────────────
  /**
   * Upload a File/Blob and return its download URL.
   * @param path  e.g. "destinations/my-image.jpg"
   */
  async uploadFile(path: string, file: File): Promise<string> {
    const fileRef = storageRef(this.storage, path);
    await uploadBytes(fileRef, file);
    return getDownloadURL(fileRef);
  }
}