
import {
    defineResultRepositoryContract
} from '../testing/repository-contracts/result.repository.contract.js';

import {
    FakeResultRepository
} from './fake-result.repository.js';


defineResultRepositoryContract(
    'FakeResultRepository',
    {
        createRepository: () => new FakeResultRepository()
    }
);
