import { Routes } from '@angular/router';
import { AdminGuard } from './guards/admin.guard';
import { rootRedirectGuard } from './guards/root-redirect.guard';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canActivate: [rootRedirectGuard],
    loadComponent: () => import('./pages/root-redirect/root-redirect.page').then(m => m.RootRedirectPage),
  },
  {
    path: 'login',
    loadComponent: () => import('./pages/login/login.page').then(m => m.LoginPage)
  },
  {
    path: 'dashboard',
    loadComponent: () => import('./pages/dashboard/dashboard.page').then(m => m.DashboardPage),
    canActivate: [AdminGuard]
  },
  {
    path: 'tourguide',
    loadComponent: () => import('./pages/tourguide/tour-guide-page').then(m => m.TourGuidePage),
    canActivate: [AdminGuard]
  },
  {
    path: 'feedback-ratings',
    loadComponent: () => import('./pages/feedback/feedback-rating.page').then(m => m.FeedbackRatingsPage),
    canActivate: [AdminGuard]
  },
  {
    path: 'monitoring',
    loadComponent: () => import('./pages/monitor/monitor-activity.page').then(m => m.MonitorActivityPage),
    canActivate: [AdminGuard]
  },
  {
    path: 'number-of-tourist',
    loadComponent: () => import('./pages/numoftourist/number-of-tourist.page').then(m => m.NumberOfTouristPage),
    canActivate: [AdminGuard]
  },
  {
    path: 'destinations',
    loadComponent: () => import('./pages/destinations/destinations.page').then(m => m.DestinationsPage),
    canActivate: [AdminGuard]
  },
  {
    path: 'tour-types',
    loadComponent: () => import('./pages/tour-types/tour-types.page').then(m => m.TourTypesPage),
    canActivate: [AdminGuard]
  },
  {
    path: 'tour-guides',
    loadComponent: () => import('./pages/tourguide-Management/tour-guide-management.page').then(m => m.TourGuideManagementPage),
    canActivate: [AdminGuard]
  },
  {
    path: 'users',
    loadComponent: () => import('./pages/users/users_page').then(m => m.UsersPage),
    canActivate: [AdminGuard]
  },
  {
    path: 'admins',
    loadComponent: () => import('./pages/admin-accounts/admin-accounts.page').then(m => m.AdminAccountsPage),
    canActivate: [AdminGuard]
  }
  ,
  {
    path: 'support/tickets',
    loadComponent: () => import('./pages/support/tickets/tickets.page').then(m => m.SupportTicketsPage),
    canActivate: [AdminGuard]
  },
  {
    path: 'support/tickets/:ticketId/chat',
    loadComponent: () => import('./pages/support/tickets/ticket-chat.page').then(m => m.TicketChatPage),
    canActivate: [AdminGuard]
  },
  {
    path: 'support/reports',
    loadComponent: () => import('./pages/support/reports/reports.page').then(m => m.SupportReportsPage),
    canActivate: [AdminGuard]
  },
  
];