<template>
  <template v-if="data">
    <pre v-for="(item, index) in data" :key="index">{{ item }}</pre>
  </template>
  <template v-else-if="error">
    <pre>Unable to decompress this file: {{ error }}</pre>
  </template>
</template>

<script>
import * as fflate from "fflate";

export default {
	props: ["filedata"],
	data: () => ({
		data: null,
		error: null,
	}),
	mounted() {
		// A corrupt or non-gzip upload used to throw straight out of mounted,
		// which took the whole preview down instead of showing one bad file.
		try {
			const parsedData = new Uint8Array(this.filedata);
			const decompressed = fflate.decompressSync(parsedData);

			const origText = fflate.strFromU8(decompressed);

			this.data = origText.split("\n").map((val) => {
				try {
					return JSON.stringify(JSON.parse(val), null, 2);
				} catch (e) {
					return val;
				}
			});
		} catch (e) {
			this.error = e.message;
		}
	},
};
</script>
