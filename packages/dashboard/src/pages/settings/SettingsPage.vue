<template>
  <q-page class="q-pa-md">
    <div class="row items-center q-mb-md">
      <q-icon name="settings" size="sm" class="q-mr-sm" />
      <div class="text-h6">Settings</div>
    </div>

    <q-banner v-if="!enabled" dense class="bg-blue-1">
      This deployment has no public space. Bind an R2 bucket named
      <code>PUBLIC_BUCKET</code> to enable the anonymous page and the limits below.
    </q-banner>

    <template v-else>
      <q-card flat bordered class="q-mb-md">
        <q-card-section>
          <div class="text-subtitle1">Public space</div>
          <div class="text-caption text-grey q-mb-md">
            Visitors reach it at
            <a href="/public" target="_blank" rel="noopener noreferrer">/public</a>. Reading is open; changing
            files needs the upload key.
          </div>

          <div class="row q-col-gutter-md">
            <div class="col-12 col-sm-6 col-md-4">
              <q-input v-model.number="form.maxBytesMb" type="number" label="Space size (MB)" dense outlined :min="1" :max="1024" />
            </div>
            <div class="col-12 col-sm-6 col-md-4">
              <q-input v-model.number="form.writeLimitPerDay" type="number" label="Writes per address per day" dense outlined :min="1" />
            </div>
            <div class="col-12 col-sm-6 col-md-4">
              <q-input v-model.number="form.requestLimitPerDay" type="number" label="Requests per address per day" dense outlined :min="1" />
            </div>
            <div class="col-12 col-sm-6 col-md-4">
              <q-input v-model.number="form.uploadBytesPerDayMb" type="number" label="Upload allowance (MB per address per day)" dense outlined :min="0" />
            </div>
            <div class="col-12 col-sm-6 col-md-4">
              <q-input v-model="form.password" type="password" label="New upload key" hint="Leave blank to keep the current one" dense outlined />
            </div>
          </div>

          <div class="row items-center q-mt-md">
            <q-btn color="primary" label="Save" :loading="saving" @click="save" />
            <q-btn flat class="q-ml-sm" label="Rotate key back to default" @click="resetKey" />
            <q-space />
            <span class="text-caption text-grey">{{ keyState }}</span>
          </div>
        </q-card-section>
      </q-card>

      <q-card flat bordered class="q-mb-md">
        <q-card-section>
          <div class="text-subtitle1 q-mb-sm">Usage</div>
          <div class="text-body2">
            <span v-if="usage.usedBytes === null">Unknown until the space is listed again</span>
            <span v-else>{{ usage.capped ? "≥ " : "" }}{{ bytesToSize(usage.usedBytes) }} of {{ bytesToSize(settings.maxBytes) }}</span>
            · {{ bytesToSize(settings.maxBytes) }} cap · {{ bytesToSize(fixed.maxObjectBytes) }} per file
          </div>
        </q-card-section>
      </q-card>

      <q-card flat bordered>
        <q-card-section>
          <div class="text-subtitle1">Maintenance</div>
          <div class="text-caption text-grey q-mb-md">
            Clearing removes every file in the public space permanently.
          </div>
          <q-btn color="negative" icon="delete_sweep" label="Clear public space" :loading="clearing" @click="confirmClear" />
          <div v-if="actionResult" class="text-caption q-mt-sm">{{ actionResult }}</div>
        </q-card-section>
      </q-card>
    </template>
  </q-page>
</template>

<script>
import { apiHandler, bytesToSize } from "src/appUtils";
import { rememberPublicKey } from "src/publicUtils";
import { useMainStore } from "stores/main-store";
import { defineComponent } from "vue";

export default defineComponent({
	name: "SettingsPage",
	data: () => ({
		form: {
			maxBytesMb: 1024,
			writeLimitPerDay: 200,
			requestLimitPerDay: 600,
			uploadBytesPerDayMb: 200,
			password: "",
		},
		settings: {},
		fixed: {},
		usage: { usedBytes: null, capped: false },
		saving: false,
		clearing: false,
		actionResult: "",
	}),
	computed: {
		enabled() {
			return this.mainStore.publicSpace?.enabled === true;
		},
		keyState() {
			return this.settings.hasCustomPassword
				? "A custom key is set"
				: "The default key is in use";
		},
	},
	watch: {
		enabled: {
			immediate: true,
			handler(value) {
				if (value) this.load();
			},
		},
	},
	methods: {
		bytesToSize,
		async load() {
			try {
				const response = await apiHandler.publicSpaceSettings();
				this.settings = response.data.settings;
				this.fixed = response.data.fixed;
				this.usage = response.data.usage;
				this.form.maxBytesMb = Math.round(
					this.settings.maxBytes / (1024 * 1024),
				);
				this.form.writeLimitPerDay = this.settings.writeLimitPerDay;
				this.form.requestLimitPerDay = this.settings.requestLimitPerDay;
				this.form.uploadBytesPerDayMb = Math.round(
					this.settings.uploadBytesPerDay / (1024 * 1024),
				);
				this.form.password = "";
			} catch (error) {
				this.notifyError(error);
			}
		},
		notifyError(error) {
			this.$q.notify({
				type: "negative",
				message:
					error?.response?.data?.msg ?? error?.message ?? "Request failed",
				timeout: 8000,
			});
		},
		async save() {
			this.saving = true;
			try {
				const payload = {
					maxBytes: Math.round(this.form.maxBytesMb * 1024 * 1024),
					writeLimitPerDay: Math.round(this.form.writeLimitPerDay),
					requestLimitPerDay: Math.round(this.form.requestLimitPerDay),
					uploadBytesPerDay: Math.round(
						this.form.uploadBytesPerDayMb * 1024 * 1024,
					),
				};
				if (this.form.password) payload.password = this.form.password;
				await apiHandler.savePublicSpaceSettings(payload);
				// The key just set is the one the management calls will ask for
				// from now on, so keep it: otherwise the next save would fail on
				// the very space this page just configured.
				if (this.form.password) rememberPublicKey(this.form.password);
				this.$q.notify({ type: "positive", message: "Settings saved" });
				await this.load();
			} catch (error) {
				this.notifyError(error);
			} finally {
				this.saving = false;
			}
		},
		async resetKey() {
			try {
				await apiHandler.savePublicSpaceSettings({ password: "" });
				// Back to the shipped default, which is not a secret worth
				// keeping.
				rememberPublicKey("");
				this.$q.notify({ type: "positive", message: "Default key restored" });
				await this.load();
			} catch (error) {
				this.notifyError(error);
			}
		},
		confirmClear() {
			this.$q
				.dialog({
					title: "Clear public space",
					message:
						"Delete every file in the public space? The upload key and these settings are kept. There is no undo.",
					cancel: true,
					ok: { color: "negative", label: "Delete all" },
				})
				.onOk(() => this.clearSpace());
		},
		async clearSpace() {
			this.clearing = true;
			this.actionResult = "";
			let deleted = 0;
			let more = false;
			try {
				// One call removes at most 20,000 objects (twenty rounds of a
				// thousand). Fifty calls is a million — far past what the free
				// plan can hold, but the loop still needs a ceiling so a stuck
				// listing cannot spin forever. Hitting it must be said out loud:
				// a sweep that stopped early and reported success is how a space
				// looks empty while still charging for what is left.
				for (let round = 0; round < 50; round++) {
					const response = await apiHandler.clearPublicSpace();
					deleted += response.data.deleted;
					more = Boolean(response.data.more);
					// A round that removed nothing will not remove anything on
					// the next one either; it would only spend the allowance.
					if (!more || !response.data.deleted) break;
				}

				this.actionResult = more
					? `Deleted ${deleted} files. Some files remain — run it again to finish.`
					: `Deleted ${deleted} file${deleted === 1 ? "" : "s"}.`;
				await this.load();
			} catch (error) {
				this.notifyError(error);
			} finally {
				this.clearing = false;
			}
		},
	},
	setup() {
		return { mainStore: useMainStore() };
	},
});
</script>
