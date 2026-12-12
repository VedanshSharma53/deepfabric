import { useGetUsersQuery } from '../api/api';
import { useAppSelector } from './hooks';

/** The person picked in the "Acting as" switcher (or undefined while loading). */
export function useCurrentUser() {
  const userId = useAppSelector((s) => s.session.userId);
  const { data: users = [] } = useGetUsersQuery();
  return users.find((u) => u.id === userId);
}
