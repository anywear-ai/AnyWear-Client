import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { confirmSignUp } from 'aws-amplify/auth';
import { getErrorMessage } from '../../lib/errors';

export default function VerifyEmailPage() {
  const [code, setCode] = useState('');
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const email = searchParams.get('email') || '';
  
  const [isPending, setIsPending] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsPending(true);
    setAuthError(null);
    
    try {
      const { isSignUpComplete } = await confirmSignUp({
        username: email,
        confirmationCode: code
      });
      
      if (isSignUpComplete) {
        navigate('/login');
      }
    } catch (err) {
      setAuthError(getErrorMessage(err, 'Invalid verification code.'));
    } finally {
      setIsPending(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm font-medium text-primary">Almost there</p>
        <h3 className="mt-1 text-xl font-semibold tracking-tight leading-6 text-foreground">Verify your email</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          We sent a 6-digit code to {email}. Enter it below to verify your account.
        </p>
      </div>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="verification-code" className="block text-sm font-medium text-muted-foreground">Verification Code</label>
          <Input
            id="verification-code"
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
            className="mt-1 block w-full border border-border rounded-md shadow-sm py-2 px-3 focus:outline-none focus:ring-ring focus:border-primary sm:text-sm"
          />
        </div>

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
          {isPending ? 'Verifying...' : 'Verify'}
        </Button>
      </form>
    </div>
  );
}
