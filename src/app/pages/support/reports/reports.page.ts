import { Component, HostListener, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AdminLayoutComponent } from '../../../shared/components/admin-layout/admin-layout.component';
import { AuthService } from '../../../services/auth.service';
import { SupportService } from '../../../services/support.service';
import { OverlayService } from '../../../services/overlay.service';

@Component({
  selector: 'app-support-reports',
  templateUrl: './reports.page.html',
  styleUrls: ['./reports.page.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, AdminLayoutComponent]
})
export class SupportReportsPage implements OnInit, OnDestroy {
  isSuperAdmin = false;
  reports: any[] = [];
  isLoading = false;
  openMenuId: string | null = null;
  menuCoords = { top: 0, left: 0 };
  private unsub: (() => void) | null = null;

  constructor(
    private support: SupportService,
    private authService: AuthService,
    private overlay: OverlayService,
  ) {}

  ngOnInit() {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.unsub = this.support.listenReports((data: any) => {
      if (!data) { this.reports = []; return; }
      if (Array.isArray(data)) this.reports = data;
      else this.reports = Object.values(data).sort((a: any, b: any) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    });
  }

  ngOnDestroy() { this.unsub?.(); }

  createdAtDate(createdAt: any): Date | null {
    if (createdAt?.toDate) return createdAt.toDate();
    if (createdAt?.seconds != null) return new Date(createdAt.seconds * 1000);
    return null;
  }

  toggleMenu(reportId: string, event: MouseEvent): void {
    event.stopPropagation();
    if (this.openMenuId === reportId) {
      this.closeMenu();
      return;
    }

    this.openMenuId = reportId;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const menuHeight = 125;
    const menuWidth = 150;
    let top = rect.bottom + 4;
    let left = rect.right - menuWidth;

    if (rect.bottom + menuHeight > window.innerHeight) {
      top = rect.top - menuHeight - 4;
    }

    this.menuCoords = {
      top: Math.max(4, Math.min(top, window.innerHeight - menuHeight - 4)),
      left: Math.max(4, Math.min(left, window.innerWidth - menuWidth - 4)),
    };
  }

  closeMenu(): void { this.openMenuId = null; }

  @HostListener('document:click')
  onDocumentClick(): void { this.closeMenu(); }

  async setStatus(r: any, status: string) {
    this.closeMenu();
    try { this.isLoading = true; await this.support.updateReport(r.id, { status }); }
    catch (err) { console.error(err); this.overlay.show('Failed to update report', 'Error'); }
    finally { this.isLoading = false; }
  }

  async deleteReport(r: any) {
    this.closeMenu();
    if (!confirm('Delete this report?')) return;
    try { this.isLoading = true; await this.support.deleteReport(r.id); }
    catch (err) { console.error(err); this.overlay.show('Failed to delete report', 'Error'); }
    finally { this.isLoading = false; }
  }
}
