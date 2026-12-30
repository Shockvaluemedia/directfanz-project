/** Whether someone may sign in to and use an account with this status. */
export function mayUseAccount(status: string): boolean {
  return status !== 'BANNED' && status !== 'DELETED';
}
