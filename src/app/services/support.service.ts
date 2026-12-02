import { Injectable } from '@angular/core';
import { FirebaseService } from './firebase.service';
import { getApps, initializeApp } from 'firebase/app';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { environment } from '../../environments/environment';

const firebaseApp = getApps().length ? getApps()[0] : initializeApp(environment.firebase);

@Injectable({ providedIn: 'root' })
export class SupportService {
  constructor(private fb: FirebaseService) {}

  // Tickets
  listenTickets(callback: (data: any) => void) { return this.fb.onValue('supportTickets', callback); }
  listenTicket(id: string, callback: (ticket: any) => void) { return this.fb.onValue(`supportTickets/${id}`, callback); }
  getTicket(id: string) { return this.fb.getData(`supportTickets/${id}`); }
  async updateTicket(id: string, data: any) { return this.fb.updateData(`supportTickets/${id}`, data); }
  async deleteTicket(id: string) {
    const functions = getFunctions(firebaseApp, 'us-central1');
    const deleteSupportTicket = httpsCallable(functions, 'deleteSupportTicket');
    return deleteSupportTicket({ ticketId: id });
  }
  listenTicketMessages(id: string, callback: (messages: any[]) => void) { return this.fb.listenTicketMessages(id, callback); }
  claimTicket(id: string, adminId: string, adminName: string) { return this.fb.claimSupportTicket(id, adminId, adminName); }
  sendTicketMessage(id: string, adminId: string, text: string) { return this.fb.sendSupportMessage(id, adminId, text); }
  markTicketRead(id: string) { return this.fb.markSupportTicketRead(id); }

}
