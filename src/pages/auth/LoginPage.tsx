import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, Link, Navigate } from 'react-router-dom';
import { signIn, fetchAuthSession } from 'aws-amplify/auth';
import { useAuthStore } from '../../store/authStore';
import { getErrorMessage } from '../../lib/errors';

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
        navigate('/dashboard');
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
    <div className="space-y-6">
      <div>
        <p className="text-sm font-medium text-primary">Your personal wardrobe</p>
        <h3 className="mt-1 text-xl font-semibold tracking-tight leading-6 text-foreground">Sign in</h3>
        <p className="mt-1 text-sm text-muted-foreground">Welcome back to AnyWear</p>
      </div>
      <form onSubmit={handleSubmit} className="space-y-4">
        <Field className="gap-1">
          <FieldLabel htmlFor="login-email" className="text-sm font-medium text-muted-foreground">Email</FieldLabel>
          <Input
            id="login-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="block w-full border border-border rounded-md shadow-sm py-2 px-3 focus:outline-none focus:ring-ring focus:border-primary sm:text-sm"
          />
        </Field>
        <Field className="gap-1">
          <FieldLabel htmlFor="login-password" className="text-sm font-medium text-muted-foreground">Password</FieldLabel>
          <div className="relative">
            <Input
              id="login-password"
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              className="block w-full border border-border rounded-md shadow-sm py-2 px-3 pr-10 focus:outline-none focus:ring-ring focus:border-primary sm:text-sm"
            />
            <Button
              type="button"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute inset-y-0 right-0 flex items-center pr-3 text-muted-foreground hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setShowPassword(!showPassword)}
            >
              {showPassword ? (
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
                </svg>
              ) : (
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              )}
            </Button>
          </div>
        </Field>

        {authError ? (
          <div className="text-destructive text-sm">
            {authError}
          </div>
        ) : null}

        <Button
          type="submit"
          disabled={isPending}
          className="w-full flex justify-center py-2 px-4 border border-transparent rounded-md shadow-sm text-sm font-medium text-primary-foreground bg-primary hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:opacity-50"
        >
          {isPending ? 'Signing in...' : 'Sign in'}
        </Button>
      </form>
      <div className="text-sm text-center">
        <Link to="/register" className="font-medium text-primary hover:text-primary">
          Don't have an account? Sign up
        </Link>
      </div>
    </div>
  );
}
