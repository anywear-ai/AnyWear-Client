import { Link } from 'react-router-dom';

import { buttonVariants } from '@/mobile/touchButtonVariants';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import WeatherWidget from '../../components/dashboard/WeatherWidget';

export default function DashboardPage() {
  return (
    <div className="flex flex-col gap-6">
      {/* Weather Widget — top of dashboard */}
      <WeatherWidget />

      {/* Existing dashboard content */}
      <Card>
        <CardHeader>
          <CardDescription>A little more prepared</CardDescription>
          <CardTitle>
            <h1>Today</h1>
          </CardTitle>
          <CardDescription>Weather and clothing guidance for your day.</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Your wardrobe is ready for what comes next.
          </p>
        </CardContent>
        <CardFooter>
          <Link to="/wardrobe" className={buttonVariants()}>Explore your wardrobe</Link>
        </CardFooter>
      </Card>
    </div>
  );
}
