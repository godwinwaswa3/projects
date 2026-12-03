import { useCallback, useState } from 'react';
import {
  createFairnessCommitment,
  generateClientSeed
} from '../api/api';

export default function useProvablyFair() {
  const [commitment, setCommitment] = useState(null);
  const [clientSeed, setClientSeed] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const prepare = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const seed = generateClientSeed();
      const result = await createFairnessCommitment();

      if (!result?.success || !result?.commitmentId ||
          !result?.serverSeedHash) {
        throw new Error(
          'Invalid fairness commitment response: ' +
          JSON.stringify(result ?? null)
        );
      }

      setClientSeed(seed);
      setCommitment({
        id: result.commitmentId,
        hash: result.serverSeedHash
      });

      return {
        commitmentId: result.commitmentId,
        clientSeed: seed,
        serverSeedHash: result.serverSeedHash
      };
    } catch (err) {
      setCommitment(null);
      setClientSeed('');
      setError(err.message || 'Fairness preparation failed');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  return {
    commitment,
    clientSeed,
    loading,
    error,
    prepare
  };
}
