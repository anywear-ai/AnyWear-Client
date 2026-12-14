import { Coins } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { useGetUsersMe } from '../../api/endpoints/users/users';
import useDailyCreditRefresh from '../../hooks/useDailyCreditRefresh';

export default function CreditDisplay() {
  const { data: user } = useGetUsersMe();
  useDailyCreditRefresh();

  const credits = user?.dailyCredits;

  // No profile means the balance is unknown, not zero: `0/10` would claim the
  // user has spent every credit.
  if (credits === undefined || credits === null) {
    return (
      <Badge
        variant="secondary"
        role="status"
        aria-label="Daily credits unavailable"
        title="Credits reset daily at midnight"
      >
        <Coins aria-hidden="true" />
        Credits unavailable
      </Badge>
    );
  }

  const isError = credits === 0;

  return (
    <Badge
      variant={isError ? 'destructive' : 'secondary'}
      role="status"
      aria-label={`${credits} of 10 daily credits remaining`}
      title="Credits reset daily at midnight"
    >
      <Coins aria-hidden="true" />
      {credits}/10 today
    </Badge>
  );
}
