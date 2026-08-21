import { Injectable } from '@angular/core';
import { FirebaseService } from './firebase.service';

@Injectable({ providedIn: 'root' })
export class SupportService {
  constructor(private fb: FirebaseService) {}

  // Tickets
  listenTickets(callback: (data: any) => void) { return this.fb.onValue('supportTickets', callback); }
  async updateTicket(id: string, data: any) { return this.fb.updateData(`supportTickets/${id}`, data); }
  async deleteTicket(id: string) { return this.fb.deleteData(`supportTickets/${id}`); }

  // Problem reports
  listenReports(callback: (data: any) => void) { return this.fb.onValue('problemReports', callback); }
  async updateReport(id: string, data: any) { return this.fb.updateData(`problemReports/${id}`, data); }
  async deleteReport(id: string) { return this.fb.deleteData(`problemReports/${id}`); }

}
