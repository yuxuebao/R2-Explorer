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
            <span v-else>{{ bytesToSize(usage.usedBytes) }} of {{ bytesToSize(settings.maxBytes) }}</span>
            · {{ bytesToSize(settings.maxBytes) }} cap · {{ bytesToSize(fixed.maxObjectBytes) }} per file
          </div>
        </q-card-section>
      </q-card>

      <q-card flat bordered>
        <q-card-section>
          <div class="text-subtitle1">Maintenance</div>
          <div class="text-caption text-grey q-mb-md">
            Copying keeps the files where they are; clearing removes them permanently.
          </div>
          <q-btn color="secondary" icon="content_copy" label="Copy to private space" :loading="copying" @click="copyToPrivate" />
          <q-btn color="negative" icon="delete_sweep" label="Clear public space" class="q-ml-sm" :loading="clearing" @click="confirmClear" />
          <div v-if="actionResult" class="text-caption q-mt-sm">{{ actionResult }}</div>
        </q-card-section>
      </q-card>
    </template>
  </q-page>
</template>

<script>
import { apiHandler, bytesToSize } from "src/appUtils";
import { useMainStore } from "stores/main-store";
import { defineComponent } from "vue";

export default defineComponent({
	name: "SettingsPage",
	data: () => ({
		form: {
			maxBytesMb: 1024,
			writeLimitPerDay: 200,
			requestLimitPerDay: 200,
			uploadBytesPerDayMb: 200,
			password: "",
		},
		settings: {},
		fixed: {},
		usage: { usedBytes: null },
		saving: false,
		copying: false,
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
				this.$q.notify({ type: "positive", message: "Default key restored" });
				await this.load();
			} catch (error) {
				this.notifyError(error);
			}
		},
		async copyToPrivate() {
			this.copying = true;
			this.actionResult = "";
			let copied = 0;
			let skipped = 0;
			try {
				// The worker copies a dozen files per call to stay inside the
				// Free plan's subrequest budget, so repeat until nothing is left.
				for (let round = 0; round < 500; round++) {
					const response = await apiHandler.copyPublicSpaceToPrivate({
						limit: 12,
					});
					const result = response.data;
					copied += result.copied;
					skipped += result.skipped;
					if (!result.hasMore) break;
				}
				this.actionResult = `Copied ${copied}, skipped ${skipped} existing.`;
				await this.load();
			} catch (error) {
				this.notifyError(error);
			} finally {
				this.copying = false;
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
			try {
				for (let round = 0; round < 50; round++) {
					const response = await apiHandler.clearPublicSpace();
					deleted += response.data.deleted;
					if (!response.data.more) break;
				}
				this.actionResult = `Deleted ${deleted} file${deleted === 1 ? "" : "s"}.`;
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
