import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AdminLayoutComponent } from '../../../shared/components/admin-layout/admin-layout.component';
import { AuthService } from '../../../services/auth.service';
import { SupportService } from '../../../services/support.service';

@Component({
  selector: 'app-ticket-chat',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, AdminLayoutComponent],
  templateUrl: './ticket-chat.page.html',
  styleUrls: ['./ticket-chat.page.scss'],
})
export class TicketChatPage implements OnInit, OnDestroy {
  ticket: any = null;
  messages: any[] = [];
  draft = '';
  isSending = false;
  private ticketId = '';
  private unsubTicket: (() => void) | null = null;
  private unsubMessages: (() => void) | null = null;

  constructor(
    private route: ActivatedRoute,
    private support: SupportService,
    public authService: AuthService,
  ) {}

  ngOnInit(): void {
    this.ticketId = this.route.snapshot.paramMap.get('ticketId') || '';
    this.unsubTicket = this.support.listenTicket(this.ticketId, ticket => {
      this.ticket = ticket;
      if (ticket) {
        void this.support.markTicketRead(this.ticketId);
        void this.claimIfAvailable();
      }
    });
    this.unsubMessages = this.support.listenTicketMessages(this.ticketId, messages => {
      this.messages = messages;
    });
  }

  ngOnDestroy(): void {
    this.unsubTicket?.();
    this.unsubMessages?.();
  }

  get adminId(): string { return this.authService.getUserId(); }
  get readOnly(): boolean {
    return !!this.ticket?.assignedAdminId && this.ticket.assignedAdminId !== this.adminId;
  }

  async claimIfAvailable(): Promise<void> {
    if (!this.ticket || this.ticket.assignedAdminId || !this.adminId) return;
    try {
      await this.support.claimTicket(this.ticketId, this.adminId, this.authService.getEmail() || this.adminId);
    } catch (err) {
      console.error('Failed to claim support ticket', err);
    }
  }

  async send(): Promise<void> {
    const text = this.draft.trim();
    if (!text || this.readOnly || this.isSending) return;
    try {
      this.isSending = true;
      await this.claimIfAvailable();
      await this.support.sendTicketMessage(this.ticketId, this.adminId, text);
      this.draft = '';
    } catch (err) {
      console.error('Failed to send support message', err);
      alert('This ticket is assigned to another admin or could not be updated.');
    } finally {
      this.isSending = false;
    }
  }

  messageDate(value: any): Date | null {
    if (value?.toDate) return value.toDate();
    if (value?.seconds != null) return new Date(value.seconds * 1000);
    return value ? new Date(value) : null;
  }
}
