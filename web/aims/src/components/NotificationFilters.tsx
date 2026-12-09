import { notificationCategoryLabels, type NotificationFilters as Filters } from '../services/notificationService'
import './notification-center.css'

export function NotificationFilters({ value, onChange }: { value: Filters; onChange: (value: Filters) => void }) {
  return <div className="aims-notification-filters" role="group" aria-label="Notification filters">
    <select aria-label="Read status" value={value.status}
      onChange={event => onChange({ ...value, status: event.target.value as Filters['status'] })}>
      <option value="all">All notifications</option>
      <option value="unread">Unread</option>
      <option value="read">Read</option>
    </select>
    <select aria-label="Notification category" value={value.category}
      onChange={event => onChange({ ...value, category: event.target.value as Filters['category'] })}>
      <option value="all">All categories</option>
      {Object.entries(notificationCategoryLabels).map(([category, label]) => <option value={category} key={category}>{label}</option>)}
    </select>
  </div>
}
