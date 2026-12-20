import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { fetchAuthSession, signIn } from 'aws-amplify/auth';
import { Eye, EyeOff } from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { buttonVariants } from '@/mobile/touchButtonVariants';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import { useAuthStore } from '../../store/authStore';
import { getErrorMessage } from '../../lib/errors';
import { COARSE_TARGET } from '@/mobile/touch';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const navigate = useNavigate();
  const setAuthenticated = useAuthStore((state) => state.setAuthenticated);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsPending(true);
    setAuthError(null);
    let invalidated = false;
    const unsubscribe = useAuthStore.subscribe((state) => {
      if (!state.isAuthenticated) invalidated = true;
    });

    const acceptSession = async () => {
      const session = await fetchAuthSession();
      const token = session.tokens?.accessToken?.toString();
      if (!mounted.current || invalidated) return;
      if (token) {
        setAuthenticated(true);
        navigate('/dashboard', { replace: true });
      } else {
        setAuthError('Authentication successful, but could not retrieve session tokens.');
      }
    };

    try {
      const { isSignedIn, nextStep } = await signIn({
        username: email,
        password,
      });

      if (isSignedIn) {
        await acceptSession();
      } else if (nextStep?.signInStep === 'CONFIRM_SIGN_UP') {
        navigate(`/verify?email=${encodeURIComponent(email)}`);
      }
    } catch (err) {
      setAuthError(getErrorMessage(err, 'Invalid email or password.'));
    } finally {
      unsubscribe();
      if (mounted.current) {
        if (invalidated) setAuthError('Your session ended. Please sign in again.');
        setIsPending(false);
      }
    }
  };

  if (isAuthenticated) return <Navigate to="/dashboard" replace />;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>Sign in</h1>
        </CardTitle>
        <CardDescription>Welcome back to AnyWear</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="login-email">Email</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="login-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </InputGroup>
            </Field>
            <Field>
              <FieldLabel htmlFor="login-password">Password</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    size="icon-xs"
                    className={COARSE_TARGET}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? <EyeOff /> : <Eye />}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </Field>
            {authError ? (
              <Alert variant="destructive">
                <AlertTitle>Sign in failed</AlertTitle>
                <AlertDescription>{authError}</AlertDescription>
              </Alert>
            ) : null}
            <Field>
              <Button type="submit" disabled={isPending}>
                {isPending ? 'Signing in...' : 'Sign in'}
              </Button>
            </Field>
          </FieldGroup>
        </form>
      </CardContent>
      <CardFooter>
        <Link to="/register" className={buttonVariants({ variant: 'link' })}>
          Don't have an account? Sign up
        </Link>
      </CardFooter>
    </Card>
  );
}
