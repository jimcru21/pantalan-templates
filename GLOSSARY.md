# Pantalan Template Catalog

The shared vocabulary for blueprints distributed separately from Pantalan.

## Language

**Template**:
A declarative blueprint for ordinary Pantalan resources. It is not a live installation and does not own the resources created from it.

**Catalog**:
The collection of available **Templates** and their presentation metadata.

**Template slug**:
The stable public identity of a **Template** across revisions.

**Template revision**:
A version of one **Template**, independent of the upstream application version.

**Schema version**:
The compatibility version of the format used to describe **Templates** and build the **Catalog**.

**Application version**:
The upstream software version a **Template** packages.

**Catalog release version**:
The identity of a published snapshot of the whole **Catalog**, independent of schema, Template and application versions.

**App**:
A Pantalan workload that runs a container **Image**.

**Image**:
The versioned container artifact an **App** runs.
