process.env.LIVEFLOW_EDITION = 'cloud';
require('./product-server').startProductServer().catch(error => {console.error(error.message);process.exitCode = 1;});
