// Android browsers only allow notifications from the service worker; the constructor throws.
export async function showNotification(title: string, options: NotificationOptions) {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      await registration.showNotification(title, options);
      return;
    }
  } catch {
    /* Try the page's own notification. */
  }
  try {
    new Notification(title, options);
  } catch {
    /* Notifications are optional. */
  }
}
